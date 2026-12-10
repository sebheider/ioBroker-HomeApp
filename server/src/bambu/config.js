/**
 * The `bambu` section of the configuration: connection of a Bambu Lab printer in LAN mode (address,
 * serial number, access code), the camera mode and whether the app may control the printer.
 *
 * Whether the printer is a Bambu Lab printer at all is decided by `octoprint.type` (see
 * octoprint/config.js); the shared printer settings (name, pop-ups …) live there, too.
 */
import { isObj } from '../util/object.js';
import { trimText } from '../util/text.js';

/** Camera modes: automatic by model, JPEG port 6000, RTSPS, own address, off. */
export const BAMBU_CAMERAS = ['auto', 'jpeg', 'rtsp', 'url', 'off'];

/**
 * Host of a pasted address: `mqtts://192.168.1.50:8883/x` -> `192.168.1.50` (scheme, port and path dropped).
 *
 * @param {unknown} value
 */
const hostOf = (value) =>
  trimText(value, 200)
    .replace(/^[a-z]+:\/\//i, '')
    .replace(/[/?#\s].*$/, '')
    .replace(/:\d+$/, '');

/**
 * Cleans the `bambu` section of the configuration.
 *
 * @param {object} [o] stored or submitted section (anything else gives the defaults)
 * @returns {{host: string, serial: string, accessCode: string, camera: string, streamUrl: string, controls: boolean}}
 */
export function sanitizeBambu(o = {}) {
  const src = isObj(o) ? o : {};
  return {
    host: hostOf(src.host),
    // serial numbers are upper-case letters and digits; spaces and dashes of a copied number are dropped
    serial: trimText(src.serial, 40)
      .toUpperCase()
      .replace(/[^A-Z0-9]/g, ''),
    accessCode: trimText(src.accessCode, 40),
    camera: BAMBU_CAMERAS.includes(src.camera) ? src.camera : 'auto',
    streamUrl: trimText(src.streamUrl, 500),
    controls: src.controls !== false,
  };
}
