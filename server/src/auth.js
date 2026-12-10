/**
 * Access protection helpers: the token comparison of the webhook and kiosk endpoints and the defence
 * against cross-site requests (CSRF) of the API and the WebSocket upgrade.
 *
 * Login itself is not handled here: inside ioBroker the web adapter authenticates every request before it
 * reaches the app (see app/http.js). These helpers protect what that login can not: the token-protected
 * endpoints in front of it, and the browser's session cookie against misuse by other pages.
 *
 * Secret comparisons hash both sides first, so that `timingSafeEqual` always compares buffers of the same
 * length and the time taken does not reveal anything about the secret.
 */
import crypto from 'node:crypto';
import { fail } from './routes/respond.js';

/**
 * SHA-256 of a value as text (fixed 32-byte length for {@link safeEqual}).
 *
 * @param {unknown} s value to hash (converted to text)
 * @returns {Buffer}
 */
const digest = (s) => crypto.createHash('sha256').update(String(s)).digest();

/**
 * Constant-time string comparison (for tokens).
 *
 * @param {unknown} a
 * @param {unknown} b
 * @returns {boolean} whether both are the same text
 */
export const safeEqual = (a, b) => crypto.timingSafeEqual(digest(a), digest(b));

/** Methods that only read: they are always allowed, even from foreign pages. */
const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);

/**
 * True for requests a browser sends on behalf of another site or of a sandboxed page (opaque origin
 * "null", e.g. the page of an external module). Such requests must not change anything – the browser
 * would otherwise attach the session cookie of the web adapter.
 *
 * @param {import('node:http').IncomingHttpHeaders} headers
 * @returns {boolean}
 */
export const foreignRequest = (headers) => headers.origin === 'null' || headers['sec-fetch-site'] === 'cross-site';

/**
 * Express middleware: rejects changing requests ({@link foreignRequest}) with 403; reading stays possible.
 * Browsers send `Sec-Fetch-Site` / `Origin` on their own, scripts in a page cannot forge them.
 *
 * @type {import('express').RequestHandler}
 */
export function blockForeignWrites(req, res, next) {
  if (SAFE_METHODS.has(req.method) || !foreignRequest(req.headers)) {
    return next();
  }
  fail(res, 403, 'api.foreignRequest');
}
