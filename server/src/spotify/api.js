/**
 * Talking to Spotify: addresses, errors with localized texts and `fetch` with timeout and one retry.
 *
 * Every error that leaves the Spotify module is a {@link SpotifyError}: a LocalizedError (see
 * i18n/index.js) whose `status` is the HTTP status the routes answer with, `text` the explanation for the
 * browser (rendered in its language) and `message` the English rendering for the log. The explanations of
 * error answers ({@link spotifyMessage}) and of requests without an answer ({@link networkMessage}) are
 * built here.
 */
import { LocalizedError, errorText, tr } from '../i18n/index.js';
import * as timers from '../util/timers.js';
import { list } from './normalize.js';

/** Spotify's accounts service (login, tokens). */
export const ACCOUNTS = 'https://accounts.spotify.com';
/** Base address of the Web API. */
export const API = 'https://api.spotify.com/v1';
/** Results per category of a search (maximum of the development mode). */
export const SEARCH_LIMIT = 10;

const REQUEST_TIMEOUT_MS = 10000;
const RETRY_DELAY_MS = 1000;
/** HTTP status of a request that got no answer from Spotify. */
const NO_ANSWER_STATUS = 502;
const DNS_ERRORS = new Set(['ENOTFOUND', 'EAI_AGAIN', 'EAI_FAIL', 'EAI_NODATA', 'EAI_NONAME']);
/** The connection could not be made: nothing reached Spotify, so the request may be sent again. */
const CONNECT_ERRORS = new Set([...DNS_ERRORS, 'ECONNREFUSED', 'ENETUNREACH', 'EHOSTUNREACH', 'ETIMEDOUT', 'UND_ERR_CONNECT_TIMEOUT']);

/**
 * Error of the Spotify integration with a localized text. Further fields set by the callers: `fatal` (the
 * login is gone, polling stops until it is renewed) and `retryAfter` (seconds, on 429).
 */
export class SpotifyError extends LocalizedError {
  /**
   * @param {number} status HTTP status for the route answer
   * @param {string|import('../i18n/index.js').I18nText} text catalog key or localized text
   * @param {{reason?: string|null, cause?: unknown}} [options] `reason` of the Web API (`NO_ACTIVE_DEVICE` …)
   */
  constructor(status, text, { reason = null, cause } = {}) {
    const t = typeof text === 'string' ? tr(text) : text;
    super(t.key, t.values, { status, cause });
    this.name = 'SpotifyError';
    this.reason = reason;
  }
}

/**
 * Explanation of an error answer of the Web API.
 *
 * @param {number} status HTTP status
 * @param {string|null} reason `error.reason` of the answer (`PREMIUM_REQUIRED`, `NO_ACTIVE_DEVICE` …)
 * @param {string} [message] `error.message` of the answer (English, from Spotify)
 * @returns {import('../i18n/index.js').I18nText}
 */
export function spotifyMessage(status, reason, message = '') {
  if (reason === 'PREMIUM_REQUIRED') {
    return tr('spotify.premiumRequired');
  }
  if (reason === 'NO_ACTIVE_DEVICE') {
    return tr('spotify.noActiveDevice');
  }
  if (status === 401) {
    return tr('spotify.loginExpired');
  }
  if (status === 403 && /not registered|developer dashboard/i.test(message)) {
    return tr('spotify.accountNotRegistered');
  }
  if (status === 403) {
    return message ? tr('spotify.actionNotAllowedDetails', { message }) : tr('spotify.actionNotAllowed');
  }
  if (status === 404) {
    return reason ? tr('spotify.notFoundReason', { reason }) : tr('spotify.deviceOrContentNotFound');
  }
  if (status === 429) {
    return tr('spotify.tooManyRequests');
  }
  if (status >= 500) {
    return tr('spotify.unavailable');
  }
  return message ? errorText(message) : tr('spotify.errorStatus', { status });
}

/**
 * Error code of a failed `fetch`: Node only says "fetch failed" and keeps the reason in `cause` (several
 * addresses tried: an AggregateError with one error per address).
 *
 * @param {unknown} err
 * @returns {string} e.g. `EAI_AGAIN`, '' if unknown
 */
export function networkCode(err) {
  const cause = err?.cause ?? err;
  return String(cause?.code ?? list(cause?.errors).find((e) => e.code)?.code ?? '');
}

/**
 * Why a request to `host` got no answer (name resolution, connection, certificate, timeout …).
 *
 * @param {unknown} err error thrown by `fetch`
 * @param {string} host e.g. `accounts.spotify.com`
 */
function noAnswerReason(err, host) {
  const code = networkCode(err);
  if (err?.name === 'TimeoutError') {
    return tr('spotify.hostTimeout', { host });
  }
  if (DNS_ERRORS.has(code)) {
    return tr('spotify.hostNotResolvable', { host, code });
  }
  if (CONNECT_ERRORS.has(code)) {
    return tr('spotify.hostNoConnection', { host, code });
  }
  if (/CERT|SELF_SIGNED|UNABLE_TO_VERIFY|ERR_TLS|ERR_SSL/.test(code)) {
    return tr('spotify.hostCertificateRejected', { host, code });
  }
  if (code === 'ECONNRESET' || code === 'EPIPE' || code.startsWith('UND_ERR')) {
    return tr('spotify.hostConnectionAborted', { host, code });
  }
  const msg = err?.cause?.message || err?.message;
  if (!msg) {
    return tr('spotify.hostUnknownError', { host });
  }
  // a technical message (English, from Node) passes through
  return `${host}: ${msg}${code && !msg.includes(code) ? ` (${code})` : ''}`;
}

/**
 * Explanation of a request to `host` that got no answer.
 *
 * @param {unknown} err error thrown by `fetch`
 * @param {string} host e.g. `accounts.spotify.com`
 * @returns {import('../i18n/index.js').I18nText} "Spotify not reachable: <reason>."
 */
export function networkMessage(err, host) {
  return tr('spotify.unreachable', { reason: noAnswerReason(err, host) });
}

/**
 * `fetch` with a timeout. A failed connection is tried once more (nothing reached Spotify yet, so even the
 * one-time code of the login stays valid).
 *
 * @param {typeof fetch} fetchImpl
 * @param {string|URL} url
 * @param {RequestInit} [init]
 * @param {{retryDelay?: number}} [opts] pause before the second attempt (ms)
 * @returns {Promise<Response>} any answer, also error answers
 * @throws {SpotifyError} status 502 without an answer, naming the reason (original error as `cause`)
 */
export async function spotifyFetch(fetchImpl, url, init = {}, { retryDelay = RETRY_DELAY_MS } = {}) {
  for (let attempt = 0; ; attempt++) {
    try {
      return await fetchImpl(url, { ...init, signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS) });
    } catch (err) {
      if (attempt === 0 && CONNECT_ERRORS.has(networkCode(err))) {
        await timers.delay(retryDelay);
        continue;
      }
      throw new SpotifyError(NO_ANSWER_STATUS, networkMessage(err, new URL(url).host), { cause: err });
    }
  }
}
