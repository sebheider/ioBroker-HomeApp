/**
 * The `frigate` section of the configuration: address and optional login of a Frigate NVR, and the
 * ioBroker.frigate instance whose datapoints report motion and people.
 *
 * The section is cleaned by config/store.js and config/defaults.js whenever the configuration is loaded or
 * saved; {@link FrigateClient} (client.js) applies the result.
 */
import { clampNumber } from '../util/number.js';
import { trimText } from '../util/text.js';

/** Ports of Frigate: 5000 is the internal port without login, 8971 the authenticated HTTPS port. */
export const FRIGATE_PORTS = Object.freeze({ http: 5000, https: 8971 });
/** Highest TCP port number. */
const MAX_PORT = 65535;
/** An ioBroker adapter instance such as `frigate.0`. */
const INSTANCE = /^[a-z0-9_-]+\.\d+$/i;
/** Longest stored password. */
const MAX_PASSWORD_LENGTH = 1024;

/**
 * Default port of Frigate for HTTP or HTTPS.
 *
 * @param {boolean} secure whether HTTPS is used
 * @returns {number} 8971 or 5000
 */
const defaultPort = (secure) => (secure ? FRIGATE_PORTS.https : FRIGATE_PORTS.http);

/**
 * Splits the host field into host, port and HTTPS: a pasted address (`https://frigate.local:8971/`) or
 * `host:port` win over the separate port and HTTPS fields; paths and anything after them are dropped.
 *
 * @param {{host?: unknown, port?: unknown, https?: unknown}} src stored or submitted section
 * @returns {{host: string, port: number, https: boolean}} the connection target
 */
function parseHost(src) {
  const host = trimText(src.host, 200);
  const secure = Boolean(src.https);
  const port = clampNumber(src.port, 1, MAX_PORT, defaultPort(secure));
  const url = /^(https?):\/\/([^/:?#\s]+)(?::(\d+))?/i.exec(host);
  if (url) {
    const https = url[1].toLowerCase() === 'https';
    return { host: url[2], port: url[3] ? clampNumber(url[3], 1, MAX_PORT, port) : defaultPort(https), https };
  }
  const hostPort = /^([^/:?#\s]+):(\d+)$/.exec(host);
  if (hostPort) {
    return { host: hostPort[1], port: clampNumber(hostPort[2], 1, MAX_PORT, port), https: secure };
  }
  return { host: host.replace(/[/?#\s].*$/, ''), port, https: secure };
}

/**
 * Cleans the `frigate` section of the configuration.
 *
 * @param {object} [f] stored or submitted section (anything else gives the defaults)
 * @returns {{enabled: boolean, host: string, port: number, https: boolean, verifySsl: boolean,
 *   username: string, password: string, instance: string, streamFps: number}} complete section
 */
export function sanitizeFrigate(f = {}) {
  const src = f && typeof f === 'object' ? f : {};
  const { host, port, https } = parseHost(src);
  const instance = trimText(src.instance, 60);
  return {
    enabled: Boolean(src.enabled),
    host,
    port: Math.round(port),
    https,
    verifySsl: Boolean(src.verifySsl),
    username: trimText(src.username, 100),
    // kept exactly as typed, like the Surveillance Station password (spaces belong to it); the cap only guards
    // the size of config.json
    password: typeof src.password === 'string' ? src.password.slice(0, MAX_PASSWORD_LENGTH) : '',
    // detections come from the datapoints of this ioBroker.frigate instance (empty: none)
    instance: INSTANCE.test(instance) ? instance : '',
    // frames per second of the MJPEG live view Frigate renders for the app
    streamFps: Math.round(clampNumber(src.streamFps, 1, 15, 5)),
  };
}
