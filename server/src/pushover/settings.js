/**
 * Settings of the push notifications (configuration section `pushover`) and the rules derived from them.
 *
 *   enabled     master switch
 *   user        user or group key of the receiver (secret, never sent to the browser)
 *   token       API token of the own Pushover application (secret)
 *   device      device name(s), comma separated; empty = all devices of the account
 *   sound       Pushover sound name; empty = the default of the account
 *   appUrl      address of the app; a notification then links to the matching page
 *   quietFrom / quietUntil  'HH:MM' (server time); in between, notifications with normal or low priority
 *               arrive silently (priority -1). High priority and emergencies still make a sound.
 *   attachImage camera / printer webcam picture is attached to camera and printer notifications
 *   cameraFollowPopup  camera notifications only when the pop-up would appear (pop-up switches and schedule)
 *   printerProgressMinutes  interval of the regular status updates while printing (event `printerProgress`)
 *   events      per kind of event { enabled, priority }, see {@link PUSH_EVENTS}
 *
 * {@link sanitizePushover} is used by the configuration (config/defaults.js, config/store.js), the test
 * message route (routes/household.js) and the service (service.js).
 */
import { toMinutes } from '../popup-rules.js';
import { clampNumber } from '../util/number.js';
import { trimText } from '../util/text.js';

/**
 * Pushover priorities: -2 no notification, -1 silent, 0 normal, 1 high (bypasses the quiet hours of the
 * phone), 2 emergency (repeated until confirmed).
 */
export const PRIORITIES = [-2, -1, 0, 1, 2];
const NO_NOTIFICATION = -2;
const SILENT = -1;

/** Kinds of events that can be pushed, with their defaults. */
export const PUSH_EVENTS = {
  alarm: { enabled: true, priority: 1 }, // own notification rules of the severity "alarm"
  warning: { enabled: true, priority: 0 }, // … "warning"
  info: { enabled: false, priority: -1 }, // … "info"
  cleared: { enabled: false, priority: -1 }, // the condition of a pushed own notification is gone again
  waste: { enabled: true, priority: 0 }, // waste collection reminder
  ventilation: { enabled: false, priority: -1 }, // ventilation advice (ventilate / close the window)
  printerDone: { enabled: true, priority: 0 },
  printerError: { enabled: true, priority: 1 },
  printerCancelled: { enabled: false, priority: 0 },
  printerPaused: { enabled: true, priority: 0 }, // e.g. filament run-out
  printerProgress: { enabled: false, priority: -1 }, // regular status update with webcam picture while printing
  people: { enabled: true, priority: 0 }, // camera: person detected (advanced detection)
  motion: { enabled: false, priority: -1 }, // camera: normal motion
};

/** Interval of the printer status updates in minutes: default and range. */
export const PRINTER_PROGRESS_MINUTES = { default: 30, min: 5, max: 720 };

/** Maximum lengths of the text settings. */
const MAX_LENGTH = { user: 50, token: 50, device: 100, sound: 30, appUrl: 300 };

/**
 * A valid priority (numbers or numeric text), otherwise `fallback`.
 *
 * @param {unknown} v priority as stored or submitted
 * @param {number} fallback default priority of the event
 * @returns {number} one of {@link PRIORITIES}
 */
const sanitizePriority = (v, fallback) => (v !== null && v !== '' && PRIORITIES.includes(Number(v)) ? Number(v) : fallback);

/**
 * Status update interval in whole minutes within its range.
 *
 * @param {unknown} v interval as stored or submitted
 * @returns {number} minutes within {@link PRINTER_PROGRESS_MINUTES}
 */
const sanitizeProgressMinutes = (v) => {
  const { min, max, default: fallback } = PRINTER_PROGRESS_MINUTES;
  return Math.round(clampNumber(v, min, max, fallback));
};

/**
 * A valid 'HH:MM' time, otherwise '' (no quiet hours).
 *
 * @param {unknown} v time as stored or submitted
 * @returns {string} `HH:MM` or ''
 */
const sanitizeTime = (v) => (v === '' || toMinutes(v) === null ? '' : String(v));

/**
 * The app address without trailing slashes; only http(s) addresses are accepted.
 *
 * @param {unknown} v address as stored or submitted
 * @returns {string} the address or ''
 */
const sanitizeAppUrl = (v) => {
  const url = trimText(v, MAX_LENGTH.appUrl);
  return /^https?:\/\//i.test(url) ? url.replace(/\/+$/, '') : '';
};

/**
 * The `events` settings: every known kind with its switch and priority.
 *
 * @param {unknown} events stored or submitted `events` section
 * @returns {Record<string, {enabled: boolean, priority: number}>} settings per key of {@link PUSH_EVENTS}
 */
function sanitizeEvents(events) {
  const given = events && typeof events === 'object' ? events : {};
  return Object.fromEntries(
    Object.entries(PUSH_EVENTS).map(([key, defaults]) => {
      const e = given[key] && typeof given[key] === 'object' ? given[key] : {};
      const enabled = typeof e.enabled === 'boolean' ? e.enabled : defaults.enabled;
      return [key, { enabled, priority: sanitizePriority(e.priority, defaults.priority) }];
    }),
  );
}

/**
 * Cleans the Pushover settings (types, ranges, unknown fields).
 *
 * @param {unknown} [settings] raw settings; anything else gives the defaults
 * @returns {object} complete settings (see the file comment)
 */
export function sanitizePushover(settings = {}) {
  const v = settings && typeof settings === 'object' ? settings : {};
  return {
    enabled: v.enabled === true,
    user: trimText(v.user, MAX_LENGTH.user),
    token: trimText(v.token, MAX_LENGTH.token),
    device: trimText(v.device, MAX_LENGTH.device),
    sound: trimText(v.sound, MAX_LENGTH.sound),
    appUrl: sanitizeAppUrl(v.appUrl),
    quietFrom: sanitizeTime(v.quietFrom),
    quietUntil: sanitizeTime(v.quietUntil),
    attachImage: v.attachImage !== false,
    cameraFollowPopup: v.cameraFollowPopup !== false,
    printerProgressMinutes: sanitizeProgressMinutes(v.printerProgressMinutes),
    events: sanitizeEvents(v.events),
  };
}

/**
 * Whether `date` lies in the quiet hours from–until (may run over midnight; equal times = no quiet hours).
 *
 * @param {{quietFrom: string, quietUntil: string}} cfg
 * @param {Date} [date]
 */
export function inQuietHours(cfg, date = new Date()) {
  const from = toMinutes(cfg.quietFrom);
  const until = toMinutes(cfg.quietUntil);
  if (from === null || until === null || from === until) {
    return false;
  }
  const m = date.getHours() * 60 + date.getMinutes();
  return from < until ? m >= from && m < until : m >= from || m < until;
}

/**
 * Priority actually sent: during the quiet hours normal and low priorities arrive silently.
 *
 * @param {{quietFrom: string, quietUntil: string}} cfg
 * @param {number} priority configured priority of the event
 * @param {Date} [date]
 * @returns {number}
 */
export function effectivePriority(cfg, priority, date = new Date()) {
  return priority <= 0 && priority > NO_NOTIFICATION && inQuietHours(cfg, date) ? SILENT : priority;
}

/**
 * Link to a page of the app.
 *
 * @param {string} appUrl address of the app ('' = none)
 * @param {string|null} [view] page of the app, e.g. `cameras`
 * @returns {string|null} null without an app address
 */
export const appLink = (appUrl, view) => (appUrl ? `${appUrl}/${view ? `#${view}` : ''}` : null);
