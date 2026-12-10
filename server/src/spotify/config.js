/**
 * The `spotify` section of the configuration: on/off, the client id of the user's Spotify app, the login
 * (refresh token and account name, written by the login only), the preferred device and the poll rhythm.
 */
import { clampNumber } from '../util/number.js';
import { trimText } from '../util/text.js';

/**
 * Cleans the `spotify` section of the configuration. `refreshToken` and `account` are written by the login
 * only (config/store.js keeps the browser from setting them).
 *
 * @param {object} [o] stored or submitted section (anything else gives the defaults)
 * @returns {{enabled: boolean, clientId: string, refreshToken: string, account: string, device: string,
 *   onlyDevice: boolean, dashboard: boolean, pauseMinutes: number, pollSeconds: number}}
 */
export function sanitizeSpotify(o = {}) {
  const s = o && typeof o === 'object' ? o : {};
  return {
    enabled: Boolean(s.enabled),
    clientId: trimText(s.clientId, 100).replace(/\s+/g, ''),
    refreshToken: trimText(s.refreshToken, 2000),
    account: trimText(s.account, 100),
    device: trimText(s.device, 100),
    onlyDevice: s.onlyDevice !== false,
    dashboard: s.dashboard !== false,
    pauseMinutes: clampNumber(s.pauseMinutes, 0, 120, 5),
    pollSeconds: clampNumber(s.pollSeconds, 2, 30, 3),
  };
}
