/**
 * Small helpers shared by the route modules: uniform JSON error answers with localized texts.
 */
import { errorText, tr } from '../i18n/index.js';

/**
 * Answers with `{ error }`: a localized source text plus its placeholder values.
 * @param {import('express').Response} res
 * @param {number} status HTTP status code
 * @param {string} key German source text (see i18n/index.js)
 * @param {Record<string, unknown>} [values]
 */
export function fail(res, status, key, values) {
  return res.status(status).json({ error: tr(key, values) });
}

/**
 * Answers with the text of a caught error (localized when it is a LocalizedError) unless the answer has
 * started already (e.g. a stream that broke off). The status of the error wins over `status`.
 * @param {import('express').Response} res
 * @param {unknown} err
 * @param {number} [status] HTTP status code for errors without their own
 */
export function sendError(res, err, status = 502) {
  if (res.headersSent) return;
  res.status(Number.isInteger(err?.status) ? err.status : status).json({ error: errorText(err) });
}

/**
 * Wraps an async handler: its result is sent as JSON, a thrown error with {@link sendError}.
 * (Express 4 does not catch rejected handlers; an unhandled rejection would end the process.)
 * @param {(req: import('express').Request) => Promise<unknown>|unknown} handler
 * @param {number} [status] HTTP status code for errors without their own
 */
export const jsonRoute = (handler, status = 502) => async (req, res) => {
  try {
    res.json(await handler(req));
  } catch (err) {
    sendError(res, err, status);
  }
};
