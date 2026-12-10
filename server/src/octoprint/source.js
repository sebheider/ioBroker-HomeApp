/**
 * Client of one OctoPrint instance (REST API, authenticated with the `X-Api-Key` header): printer state,
 * temperature history and the webcam (snapshots and MJPEG stream).
 *
 * {@link PrinterService} (service.js) polls {@link OctoPrintSource#read}; a failure is turned into a
 * localized explanation by {@link connectionMessage} and shown as the `error` of the printer state. The API
 * key is only sent to OctoPrint's own origin, never to a webcam on another host. Errors that may reach the
 * browser (HTTP answers of the routes, the printer state) are LocalizedErrors.
 */
import http from 'node:http';
import https from 'node:https';
import { LocalizedError, tr } from '../i18n/index.js';
import { trimText } from '../util/text.js';
import { HOST_NOT_FOUND_CODES, UNREACHABLE_CODES, codeOf, fallbackErrorText } from './errors.js';
import { normalizeStatus, tempHistory } from './status.js';
import { originOf, webcamSettings, webcamUrls } from './webcam.js';

/** How often version, user, printer name and webcam settings are read again. */
const META_REFRESH_MS = 10 * 60000;
/** Timeout of an API or snapshot request. */
const REQUEST_TIMEOUT_MS = 8000;
/** Timeout until the webcam stream answers. */
const STREAM_TIMEOUT_MS = 15000;
/** Largest JSON answer accepted (the temperature history is the largest one). */
const MAX_JSON_BYTES = 4 * 1024 * 1024;
/** Largest webcam picture accepted. */
const MAX_IMAGE_BYTES = 10 * 1024 * 1024;
/** Entries of the temperature history requested (OctoPrint keeps about 30 minutes). */
const HISTORY_ENTRIES = 900;
/** Answer of `/api/printer` while the printer is not connected to OctoPrint. */
const PRINTER_NOT_CONNECTED = 409;
/** HTTP status codes of a rejected API key. */
const AUTH_STATUSES = new Set([401, 403]);

/**
 * Localized explanation of a failed request to OctoPrint (shown as the `error` of the printer state).
 *
 * @param {unknown} err error of a request (`status` = HTTP status, `code` = Node error code)
 * @returns {import('../i18n/index.js').I18nText}
 */
export function connectionMessage(err) {
  const code = codeOf(err);
  const msg = String(err?.message || '');
  if (AUTH_STATUSES.has(err?.status)) {
    return tr('printer.octoprintApiKeyInvalid');
  }
  if (code === 'ECONNREFUSED') {
    return tr('printer.octoprintConnectionRefused');
  }
  if (HOST_NOT_FOUND_CODES.has(code)) {
    return tr('printer.hostNotFound');
  }
  if (/CERT|SELF_SIGNED|UNABLE_TO_VERIFY/.test(code) || /certificate/i.test(msg)) {
    return tr('printer.certificateUntrusted');
  }
  if (code === 'EPROTO' || /wrong version number|ssl/i.test(msg)) {
    return tr('printer.httpsPortMismatch');
  }
  if (UNREACHABLE_CODES.has(code)) {
    return tr('printer.octoprintUnreachable');
  }
  return fallbackErrorText(err);
}

/**
 * Reads a complete response body.
 *
 * @param {import('node:http').IncomingMessage} res
 * @param {number} limit largest accepted size in bytes
 * @returns {Promise<Buffer>}
 * @throws {LocalizedError} when the body exceeds `limit` (the response is destroyed)
 */
async function readBody(res, limit) {
  const chunks = [];
  let size = 0;
  for await (const chunk of res) {
    size += chunk.length;
    if (size > limit) {
      res.destroy();
      throw new LocalizedError('printer.responseTooLarge');
    }
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

/**
 * Origin (`http://host:port`) of an address, null if it is no valid URL.
 *
 * @param {string} address absolute address
 * @returns {string|null} the origin
 */
function originOrNull(address) {
  try {
    return new URL(address).origin;
  } catch {
    return null;
  }
}

/** Talks to one OctoPrint instance (state, webcam, temperature history). */
export class OctoPrintSource {
  /** @param {ReturnType<typeof import('./config.js').sanitizeOctoPrint>} cfg */
  constructor(cfg) {
    this.cfg = cfg;
    this.origin = originOf(cfg);
    /** Origin the API key may be sent to (null: the configured address is invalid). */
    this.base = originOrNull(this.origin);
    this.agents = {
      http: new http.Agent({ keepAlive: true }),
      https: new https.Agent({ keepAlive: true, rejectUnauthorized: Boolean(cfg.verifySsl) }),
    };
    this.meta = null;
    this.metaAt = 0;
    /** Snapshot address that delivered the last picture (tried first next time). */
    this.goodSnapshot = null;
  }

  /**
   * GET request; resolves with the response as soon as its headers arrive.
   *
   * @param {string} href absolute address
   * @param {{timeout?: number, json?: boolean}} [opts] `json` asks for a JSON answer
   * @returns {Promise<import('node:http').IncomingMessage>}
   */
  request(href, { timeout = REQUEST_TIMEOUT_MS, json = false } = {}) {
    return new Promise((resolve, reject) => {
      const url = new URL(href);
      const secure = url.protocol === 'https:';
      const headers = json ? { Accept: 'application/json' } : {};
      if (url.origin === this.base && this.cfg.apiKey) {
        headers['X-Api-Key'] = this.cfg.apiKey;
      }
      const options = { method: 'GET', agent: this.agents[secure ? 'https' : 'http'], timeout, headers };
      const req = (secure ? https : http).request(url, options, resolve);
      req.on('timeout', () => req.destroy(Object.assign(new Error('Request timed out'), { code: 'ETIMEDOUT' })));
      req.on('error', reject);
      req.end();
    });
  }

  /**
   * JSON request to the API.
   *
   * @param {string} path e.g. `/api/job`
   * @param {number[]} [noData] status codes that mean "no data" (answer null)
   * @throws {LocalizedError} invalid address, HTTP error (with `status`) or an answer that is no JSON
   */
  async get(path, noData = []) {
    if (!this.base) {
      throw new LocalizedError('printer.invalidAddress');
    }
    const res = await this.request(this.origin + path, { json: true });
    const body = await readBody(res, MAX_JSON_BYTES);
    if (noData.includes(res.statusCode)) {
      return null;
    }
    if (res.statusCode >= 400) {
      throw new LocalizedError('printer.octoprintHttpError', { status: res.statusCode }, { status: res.statusCode });
    }
    try {
      return JSON.parse(body.toString('utf8'));
    } catch {
      throw new LocalizedError('printer.octoprintNoJson');
    }
  }

  /** Reads version, user of the key, printer name and webcam settings; each part may be missing (permissions). */
  async loadMeta() {
    const optional = (path) => this.get(path).catch(() => null);
    const [version, user, settings] = await Promise.all(['/api/version', '/api/currentuser', '/api/settings'].map(optional));
    if (!version) {
      return;
    }
    this.meta = {
      version: trimText(version.text || (version.server ? `OctoPrint ${version.server}` : ''), 60) || null,
      user: user?.name ? trimText(user.name, 80) : null,
      name: trimText(settings?.appearance?.name, 80),
      webcam: webcamSettings(settings),
    };
    this.metaAt = Date.now();
  }

  /**
   * Current state plus `meta` (version, user, name, webcam).
   *
   * @throws {Error} if OctoPrint is not reachable or the key is not accepted (see {@link connectionMessage})
   */
  async read() {
    if (!this.meta || Date.now() - this.metaAt > META_REFRESH_MS) {
      await this.loadMeta();
    }
    const [job, printer] = await Promise.all([this.get('/api/job'), this.get('/api/printer?exclude=sd', [PRINTER_NOT_CONNECTED])]);
    return { ...normalizeStatus({ job, printer }), meta: this.meta };
  }

  /** Temperature curves of the last ~30 minutes (empty while the printer is not connected). */
  async temps() {
    const data = await this.get(`/api/printer?history=true&limit=${HISTORY_ENTRIES}&exclude=sd,state`, [PRINTER_NOT_CONNECTED]);
    return tempHistory(data?.temperature?.history);
  }

  /** Snapshot addresses to try, the one that worked last time first. */
  snapshotCandidates() {
    const urls = webcamUrls(this.cfg, this.meta?.webcam, 'snapshot');
    return urls.includes(this.goodSnapshot) ? [this.goodSnapshot, ...urls.filter((u) => u !== this.goodSnapshot)] : urls;
  }

  /**
   * One picture from `href`; any answer that is not an image is refused.
   *
   * @param {string} href absolute snapshot address
   * @returns {Promise<{body: Buffer, type: string}>} the picture with its content type
   */
  async fetchPicture(href) {
    const res = await this.request(href);
    const type = String(res.headers['content-type'] || '');
    if (res.statusCode !== 200 || !type.startsWith('image/')) {
      // destroy instead of draining: a stream URL given as snapshot address would never end
      res.destroy();
      throw new Error(`HTTP ${res.statusCode}${type ? ` (${type.split(';')[0]})` : ''}`);
    }
    return { body: await readBody(res, MAX_IMAGE_BYTES), type };
  }

  /**
   * Current webcam picture, from the first address that delivers one.
   *
   * @returns {Promise<{body: Buffer, type: string}>}
   * @throws {LocalizedError} naming the reason of the last failed address
   */
  async snapshot() {
    let lastError = null;
    for (const href of this.snapshotCandidates()) {
      try {
        const picture = await this.fetchPicture(href);
        this.goodSnapshot = href;
        return picture;
      } catch (err) {
        lastError = err;
      }
    }
    throw lastError
      ? new LocalizedError('printer.webcamPictureUnavailableReason', { reason: connectionMessage(lastError) })
      : new LocalizedError('printer.webcamPictureUnavailable');
  }

  /**
   * Opens the MJPEG stream of the webcam.
   *
   * @returns {Promise<import('node:http').IncomingMessage>} the upstream response, to be piped to the browser
   * @throws {LocalizedError} when no address delivers a multipart stream
   */
  async openStream() {
    for (const href of webcamUrls(this.cfg, this.meta?.webcam, 'stream')) {
      try {
        const res = await this.request(href, { timeout: STREAM_TIMEOUT_MS });
        if (res.statusCode === 200 && /multipart/i.test(String(res.headers['content-type'] || ''))) {
          return res;
        }
        res.destroy();
      } catch {
        /* next address */
      }
    }
    throw new LocalizedError('printer.webcamStreamUnavailable');
  }

  /** Closes the keep-alive connections to OctoPrint. */
  close() {
    this.agents.http.destroy();
    this.agents.https.destroy();
  }
}
