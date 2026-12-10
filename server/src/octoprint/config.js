/**
 * The `octoprint` section of the configuration: kind of printer connection, OctoPrint address and key,
 * and the settings every printer shares (name, webcam display, overview, pop-ups).
 *
 * The section is cleaned by config/store.js and config/defaults.js whenever the configuration is loaded or
 * saved; {@link PrinterService} (service.js) applies the result.
 */
import { clampNumber } from '../util/number.js';
import { trimText } from '../util/text.js';

/** Where the webcam pop-up appears (same choices as the camera pop-up). */
export const PRINTER_POPUP_POSITIONS = ['center', 'corner'];
/** Allowed sizes of the printer pop-up. */
export const PRINTER_POPUP_SIZES = ['medium', 'large', 'full'];
/** Kinds of printer connection (the Bambu Lab connection itself lives in the `bambu` section). */
export const PRINTER_TYPES = ['octoprint', 'bambu'];

/** Highest TCP port number. */
const MAX_PORT = 65535;

/**
 * Default port of HTTP or HTTPS.
 *
 * @param {boolean} secure whether HTTPS is used
 * @returns {number} 443 or 80
 */
const defaultPort = (secure) => (secure ? 443 : 80);

/**
 * A port from the configuration or a pasted address, limited to the valid range.
 *
 * @param {unknown} value port as entered (number or numeric string)
 * @param {number} fallback port used when `value` is no number
 * @returns {number} port between 1 and 65535
 */
const portOf = (value, fallback) => clampNumber(value, 1, MAX_PORT, fallback);

/**
 * Splits the host field into host, port and HTTPS: a pasted address (`http://octopi.local:5000/`) or
 * `host:port` win over the separate port and HTTPS fields; paths and anything after them are dropped.
 *
 * @param {{host?: unknown, port?: unknown, https?: unknown}} src stored or submitted section
 * @returns {{host: string, port: number, https: boolean}} the connection target
 */
function parseHost(src) {
  const host = trimText(src.host, 200);
  const secure = Boolean(src.https);
  const port = portOf(src.port, defaultPort(secure));
  const url = /^(https?):\/\/([^/:?#\s]+)(?::(\d+))?/i.exec(host);
  if (url) {
    const https = url[1].toLowerCase() === 'https';
    return { host: url[2], port: url[3] ? portOf(url[3], port) : defaultPort(https), https };
  }
  const hostPort = /^([^/:?#\s]+):(\d+)$/.exec(host);
  if (hostPort) {
    return { host: hostPort[1], port: portOf(hostPort[2], port), https: secure };
  }
  return { host: host.replace(/[/?#\s].*$/, ''), port, https: secure };
}

/**
 * Cleans the `octoprint` section of the configuration.
 *
 * @param {object} [o] stored or submitted section (anything else gives the defaults)
 * @returns {object} complete section with every value in its allowed range
 */
export function sanitizeOctoPrint(o = {}) {
  const src = o && typeof o === 'object' ? o : {};
  const { host, port, https } = parseHost(src);
  return {
    enabled: Boolean(src.enabled),
    type: PRINTER_TYPES.includes(src.type) ? src.type : 'octoprint',
    name: trimText(src.name, 80),
    host,
    port: Math.round(port),
    https,
    verifySsl: Boolean(src.verifySsl),
    apiKey: trimText(src.apiKey, 200),
    pollSeconds: clampNumber(src.pollSeconds, 2, 60, 5),
    snapshotUrl: trimText(src.snapshotUrl, 500),
    streamUrl: trimText(src.streamUrl, 500),
    webcamRefreshSeconds: clampNumber(src.webcamRefreshSeconds, 0.5, 300, 2),
    webcamLive: src.webcamLive !== false,
    dashboard: src.dashboard !== false,
    popup: src.popup !== false,
    popupMinutes: clampNumber(src.popupMinutes, 1, 240, 15),
    popupSeconds: clampNumber(src.popupSeconds, 3, 600, 20),
    popupOnFinish: src.popupOnFinish !== false,
    popupPosition: PRINTER_POPUP_POSITIONS.includes(src.popupPosition) ? src.popupPosition : 'corner',
    popupSize: PRINTER_POPUP_SIZES.includes(src.popupSize) ? src.popupSize : 'medium',
  };
}
