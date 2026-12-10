/**
 * Webcam of an OctoPrint printer: its settings and the addresses to try for snapshots and the MJPEG stream.
 *
 * OctoPi reports its snapshot address as `http://127.0.0.1:8080/?action=snapshot`, which only works on the
 * Pi itself; such loopback addresses are pointed at the OctoPrint host, and the snapshot address is also
 * derived from the stream address (`/webcam/?action=stream` -> `/webcam/?action=snapshot`). Addresses
 * entered by hand win over everything OctoPrint reports. {@link defaultWebcam} is the webcam description
 * of sources that have no OctoPrint settings (Bambu Lab, demo).
 */

/** Host names that only reach the machine itself. */
const LOOPBACK = new Set(['127.0.0.1', 'localhost', '0.0.0.0', '[::1]']);

/** Default ports of HTTP and HTTPS (left out of addresses). */
const DEFAULT_PORT = { http: 80, https: 443 };

/** Last resort addresses of the webcam on OctoPi. */
const OCTOPI_SNAPSHOT = '/webcam/?action=snapshot';
const OCTOPI_STREAM = '/webcam/?action=stream';

/**
 * First value that is set (not undefined, null or '').
 *
 * @param {...unknown} values candidates, best first
 * @returns {unknown} the first set value, undefined if none
 */
const firstSet = (...values) => values.find((v) => v !== undefined && v !== null && v !== '');

/**
 * The object at `value`, or an empty one.
 *
 * @param {unknown} value value to check
 * @returns {Record<string, unknown>} `value` if it is an object, else `{}`
 */
const objectOr = (value) => (value && typeof value === 'object' ? value : {});

/**
 * Webcam settings from `/api/settings`. OctoPrint up to 1.8 keeps them in `webcam`, from 1.9 in the
 * plugin `classicwebcam`; both are read (the plugin wins).
 *
 * @param {object|null|undefined} settings answer of `/api/settings`
 * @returns {{enabled: boolean, streamUrl: string, snapshotUrl: string, flipH: boolean, flipV: boolean,
 *   rotate90: boolean, ratio: '16:9'|'4:3'}|null} null if the settings could not be read
 */
export function webcamSettings(settings) {
  if (!settings || typeof settings !== 'object') {
    return null;
  }
  const legacy = objectOr(settings.webcam);
  const plugin = objectOr(settings.plugins?.classicwebcam);
  return {
    enabled: legacy.webcamEnabled !== false,
    streamUrl: String(firstSet(plugin.stream, legacy.streamUrl) ?? ''),
    snapshotUrl: String(firstSet(plugin.snapshot, legacy.snapshotUrl) ?? ''),
    flipH: Boolean(firstSet(plugin.flipH, legacy.flipH)),
    flipV: Boolean(firstSet(plugin.flipV, legacy.flipV)),
    rotate90: Boolean(firstSet(plugin.rotate90, legacy.rotate90)),
    ratio: String(firstSet(plugin.streamRatio, legacy.streamRatio) ?? '') === '4:3' ? '4:3' : '16:9',
  };
}

/**
 * Webcam description of a source without OctoPrint settings: no own addresses, no rotation, 16:9.
 *
 * @param {boolean} [enabled]
 */
export const defaultWebcam = (enabled = true) => ({
  enabled,
  streamUrl: '',
  snapshotUrl: '',
  flipH: false,
  flipV: false,
  rotate90: false,
  ratio: '16:9',
});

/**
 * Base address of OctoPrint, e.g. `http://192.168.1.20` (default ports are left out).
 *
 * @param {{https: boolean, host: string, port: number}} cfg sanitized `octoprint` section
 * @returns {string}
 */
export function originOf(cfg) {
  const scheme = cfg.https ? 'https' : 'http';
  return `${scheme}://${cfg.host}${cfg.port === DEFAULT_PORT[scheme] ? '' : `:${cfg.port}`}`;
}

/**
 * Addresses to try for the webcam picture (`snapshot`) or the MJPEG stream (`stream`), best first.
 * A hand-made address wins; relative addresses are resolved against OctoPrint, loopback addresses
 * (OctoPi: `http://127.0.0.1:8080/?action=snapshot`) point to the OctoPrint host instead.
 *
 * @param {object} cfg sanitized `octoprint` section (host, port, https, own snapshotUrl / streamUrl)
 * @param {ReturnType<typeof webcamSettings>} webcam settings reported by OctoPrint (null if unknown)
 * @param {'snapshot'|'stream'} kind
 * @returns {string[]} absolute http(s) addresses without duplicates
 */
export function webcamUrls(cfg, webcam, kind) {
  const origin = originOf(cfg);
  const out = [];
  const add = (address) => {
    if (!address) {
      return;
    }
    try {
      const url = new URL(address, `${origin}/`);
      if (url.protocol !== 'http:' && url.protocol !== 'https:') {
        return;
      }
      if (LOOPBACK.has(url.hostname)) {
        url.hostname = cfg.host;
      }
      if (!out.includes(url.href)) {
        out.push(url.href);
      }
    } catch {
      /* not a URL */
    }
  };
  const own = kind === 'snapshot' ? cfg.snapshotUrl : cfg.streamUrl;
  if (own) {
    add(own);
    return out;
  }
  const stream = webcam?.streamUrl || '';
  if (kind === 'snapshot') {
    if (/action=stream/.test(stream)) {
      add(stream.replace('action=stream', 'action=snapshot'));
    }
    add(webcam?.snapshotUrl);
    add(OCTOPI_SNAPSHOT);
  } else {
    add(stream);
    add(OCTOPI_STREAM);
  }
  return out;
}
