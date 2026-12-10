/**
 * Sending push notifications through the Pushover API (https://pushover.net/api).
 *
 * app/events.js (cameras, 3D printer) and app/notifications.js (notification rules, waste and ventilation
 * hints) call {@link PushoverService#notify}; app/apply-config.js applies the settings and routes/household.js
 * shows the {@link PushoverService#status} and sends the test message ({@link PushoverService#send}).
 * `notify` applies the settings: whether the kind of event is switched on, its priority and the quiet hours,
 * the link to the page of the app, the attached picture, and a rate limit that protects the monthly quota.
 *
 * Titles and messages may be localized texts. A phone has no browser that could pick a language, so they are
 * rendered in the server language when sent; the status of the settings page shows them in the language of
 * the browser.
 *
 * Nothing is sent in demo mode (the simulation produces events all the time); the test message works.
 */
import { LocalizedError, errorText, getServerLocale, renderValue, translate } from '../i18n/index.js';
import { trimText } from '../util/text.js';
import { appLink, effectivePriority, sanitizePushover } from './settings.js';

/** Pushover message endpoint. */
export const PUSHOVER_API = 'https://api.pushover.net/1/messages.json';
/** Emergency notifications are repeated this often (s) until confirmed in the Pushover app, at most this long (s). */
const EMERGENCY_PRIORITY = 2;
const EMERGENCY = { retry: 60, expire: 3600 };
/** At most this many notifications per window; protects the monthly quota of the Pushover application. */
const RATE_LIMIT = 30;
const RATE_WINDOW_MS = 10 * 60 * 1000;
const TIMEOUT_MS = 15000;
/** Pushover accepts attachments up to 5 MB, only real images. */
const MAX_IMAGE_BYTES = 5 * 1024 * 1024;
const IMAGE_TYPES = /^image\/(jpeg|png|gif|webp)$/;
/** Length limits of the API, and the fallbacks for empty texts (Pushover rejects an empty message). */
const MAX_TITLE_LENGTH = 250;
const MAX_MESSAGE_LENGTH = 1024;
const DEFAULT_TITLE = 'HomeApp';
const EMPTY_MESSAGE = '–';

/**
 * @typedef {{type: string, body: Buffer}} Picture
 * @typedef {string|import('../i18n/index.js').I18nText} Text plain or localized text
 */

/**
 * A text in the server language (see the file comment).
 *
 * @param {Text} text plain or localized text
 * @returns {string} the rendered text
 */
const serverText = (text) => renderValue(text, getServerLocale());

/**
 * Loads the picture of a notification; a failure only costs the picture, never the notification.
 *
 * @param {() => Promise<Picture|null>} load loads the picture
 * @returns {Promise<Picture|null>} the picture, null on failure
 */
async function loadPicture(load) {
  try {
    return await load();
  } catch {
    return null;
  }
}

/**
 * True for a picture Pushover accepts as attachment.
 *
 * @param {Picture|null|undefined} image picture to attach
 * @returns {boolean} true if type and size are accepted
 */
const attachable = (image) => Boolean(image?.body && IMAGE_TYPES.test(image.type) && image.body.length <= MAX_IMAGE_BYTES);

/**
 * Form of one message (see {@link PushoverService#send}).
 *
 * @param {object} msg the message
 * @param {Text} msg.title title
 * @param {Text} msg.message text
 * @param {number} msg.priority Pushover priority (-2 … 2)
 * @param {string|null} msg.url link to the app, null for none
 * @param {Picture|null} msg.image attached picture, null for none
 * @param {object} cfg sanitized settings (`token`, `user`, `device`, `sound`)
 * @returns {FormData} the form for the API
 */
function messageForm({ title, message, priority, url, image }, cfg) {
  const form = new FormData();
  form.set('token', cfg.token);
  form.set('user', cfg.user);
  form.set('title', trimText(serverText(title), MAX_TITLE_LENGTH) || DEFAULT_TITLE);
  form.set('message', trimText(serverText(message), MAX_MESSAGE_LENGTH) || EMPTY_MESSAGE);
  form.set('priority', String(priority));
  if (priority === EMERGENCY_PRIORITY) {
    form.set('retry', String(EMERGENCY.retry));
    form.set('expire', String(EMERGENCY.expire));
  }
  if (cfg.device) {
    form.set('device', cfg.device.replace(/\s+/g, ''));
  }
  if (cfg.sound) {
    form.set('sound', cfg.sound);
  }
  if (url) {
    form.set('url', url);
    form.set('url_title', translate(getServerLocale(), 'pushover.openInApp'));
  }
  if (attachable(image)) {
    form.set('attachment', new Blob([image.body], { type: image.type }), `image.${image.type.split('/')[1]}`);
  }
  return form;
}

/**
 * JSON body of an answer, null if it has none.
 *
 * @param {Response} res answer of the Pushover API
 * @returns {Promise<object|null>} the parsed body
 */
async function readJson(res) {
  try {
    return await res.json();
  } catch {
    return null;
  }
}

/** Sends notifications through the Pushover API according to the settings. */
export class PushoverService {
  /**
   * @param {{fetchImpl?: typeof fetch, now?: () => number}} [options] injectable for tests
   */
  constructor({ fetchImpl = (...args) => fetch(...args), now = () => Date.now() } = {}) {
    this.fetch = fetchImpl;
    this.now = now;
    this.cfg = sanitizePushover();
    this.demo = false;
    /** Send times within the rate limit window. */
    this.sentAt = [];
    /** @type {{ts: number, title: Text, event: string}|null} */
    this.lastSent = null;
    /** @type {{ts: number, message: import('../i18n/index.js').I18nText}|null} */
    this.lastError = null;
    /** The rate limit was hit (logged once per episode). */
    this.throttled = false;
  }

  /**
   * Applies the Pushover settings.
   *
   * @param {unknown} cfg raw or sanitized `pushover` section of the configuration
   * @param {{demo?: boolean}} [options] in demo mode nothing is sent
   */
  configure(cfg, { demo = false } = {}) {
    this.cfg = sanitizePushover(cfg);
    this.demo = demo;
  }

  /** Configured, switched on and not in demo mode. */
  get active() {
    return Boolean(this.cfg.enabled && this.cfg.user && this.cfg.token && !this.demo);
  }

  /**
   * Whether events of this kind are pushed at all.
   *
   * @param {string} event key of PUSH_EVENTS
   */
  wants(event) {
    const settings = this.cfg.events[event];
    // priority -2 means "no notification"
    return this.active && Boolean(settings?.enabled) && settings.priority > -2;
  }

  /**
   * State for the settings page.
   *
   * @returns {{active: boolean, demo: boolean, lastSent: object|null, lastError: object|null}}
   */
  status() {
    return { active: this.active, demo: this.demo, lastSent: this.lastSent, lastError: this.lastError };
  }

  /**
   * Pushes one event if its kind is switched on. Errors are logged and kept for the status, never thrown.
   *
   * @param {string} event key of PUSH_EVENTS
   * @param {{title: Text, message: Text, view?: string|null, image?: (() => Promise<Picture|null>)|null,
   *   forceImage?: boolean}} notification `view`: page of the app the notification links to,
   *   `forceImage`: the picture is the point of the message, it is attached even when `attachImage` is off
   * @returns {Promise<boolean>} whether it was sent
   */
  async notify(event, { title, message, view = null, image = null, forceImage = false }) {
    if (!this.wants(event)) {
      return false;
    }
    const now = this.now();
    if (this.rateLimited(now)) {
      return false;
    }
    const picture = image && (this.cfg.attachImage || forceImage) ? await loadPicture(image) : null;
    const priority = effectivePriority(this.cfg, this.cfg.events[event].priority, new Date(now));
    try {
      await this.send({ title, message, priority, url: appLink(this.cfg.appUrl, view), image: picture });
      this.lastSent = { ts: now, title, event };
      return true;
    } catch (err) {
      this.lastError = { ts: now, message: errorText(err) };
      console.warn(`[Pushover] ${serverText(title)}: ${err.message}`);
      return false;
    }
  }

  /**
   * Counts a notification against the rate limit; true if it must be dropped.
   *
   * @param {number} now current time in ms
   * @returns {boolean} true if the rate limit is reached
   */
  rateLimited(now) {
    this.sentAt = this.sentAt.filter((t) => now - t < RATE_WINDOW_MS);
    if (this.sentAt.length >= RATE_LIMIT) {
      if (!this.throttled) {
        console.warn(`[Pushover] More than ${RATE_LIMIT} notifications in ${RATE_WINDOW_MS / 60000} minutes, dropping further ones.`);
      }
      this.throttled = true;
      return true;
    }
    this.throttled = false;
    this.sentAt.push(now);
    return false;
  }

  /**
   * Sends one message (also used for the test message with unsaved credentials).
   *
   * @param {{title: Text, message: Text, priority?: number, url?: string|null, image?: Picture|null}} msg
   * @param {object} [cfg] sanitized settings to use; default: the configured ones
   * @returns {Promise<object>} the answer of the API
   * @throws {LocalizedError} when the credentials are missing, Pushover is unreachable or rejects the message
   */
  async send({ title, message, priority = 0, url = null, image = null }, cfg = this.cfg) {
    if (!cfg.user || !cfg.token) {
      throw new LocalizedError('pushover.credentialsMissing');
    }
    const form = messageForm({ title, message, priority, url, image }, cfg);
    let res;
    try {
      res = await this.fetch(PUSHOVER_API, { method: 'POST', body: form, signal: AbortSignal.timeout(TIMEOUT_MS) });
    } catch (err) {
      throw new LocalizedError('pushover.unreachable', { error: err.cause?.code ?? err.message }, { cause: err });
    }
    const body = await readJson(res);
    if (!res.ok || body?.status !== 1) {
      const errors = Array.isArray(body?.errors) && body.errors.length ? body.errors.join(', ') : `HTTP ${res.status}`;
      throw new LocalizedError('pushover.rejected', { errors });
    }
    return body;
  }
}
