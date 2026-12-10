/**
 * One connection to DSM for one configuration: HTTP(S) transport, API discovery and the login session.
 *
 * The Surveillance Station client (client.js) creates a new session whenever the configuration changes and
 * closes the old one. Requests of a closed session reject, so results of a request that was started for an
 * older configuration can never overwrite the state of the new one.
 *
 * Every Web API call carries the session id (`_sid`). When DSM reports an expired session the call logs in
 * again and is repeated once (see {@link DsmSession#withSession}). Concurrent callers share one login.
 */
import http from 'node:http';
import https from 'node:https';
import { LocalizedError } from '../i18n/index.js';
import { loginError, loginParams } from './auth.js';

/** API error codes that mean "session expired / invalid": log in again and repeat the request once. */
const SESSION_ERRORS = new Set([105, 106, 107, 119]);
/** APIs whose paths and versions are discovered through SYNO.API.Info. */
const APIS = [
  'SYNO.API.Auth',
  'SYNO.SurveillanceStation.Camera',
  'SYNO.SurveillanceStation.Event',
  'SYNO.SurveillanceStation.VideoStreaming',
];
/** API without which the station counts as "not installed". */
const CAMERA_API = 'SYNO.SurveillanceStation.Camera';
/** Default ports of DSM. */
const DEFAULT_PORTS = { http: 5000, https: 5001 };
const REQUEST_TIMEOUT_MS = 10000;

/**
 * Reads a complete response body into a Buffer.
 *
 * @param {import('node:http').IncomingMessage} res response stream
 */
export async function readBody(res) {
  const chunks = [];
  for await (const chunk of res) {
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

/** Connection and login session to one DSM (see the file comment). */
export class DsmSession {
  /**
   * @param {{host: string, port?: number, https?: boolean, verifySsl?: boolean, account: string,
   *   password: string, deviceId?: string}} cfg surveillance configuration; a device id issued after a
   *   2-factor login is written back into it, so renewals of the session use it right away
   * @param {{otp?: string|null, onDeviceId?: (id: string) => void}} [options] `otp`: one-time 2-factor code
   *   for the first login (never stored), `onDeviceId`: receives the device id DSM issued for it
   */
  constructor(cfg, { otp = null, onDeviceId = () => {} } = {}) {
    this.cfg = cfg;
    this.otp = otp ? String(otp).replace(/\s+/g, '') : null;
    this.onDeviceId = onDeviceId;
    /** Session id of the current login. */
    this.sid = null;
    /** Result of SYNO.API.Info: API name -> { path, minVersion, maxVersion }. */
    this.apis = null;
    /** Login in flight, shared by concurrent callers. */
    this.loginPromise = null;
    this.closed = false;
    this.agent = cfg.https
      ? new https.Agent({ rejectUnauthorized: Boolean(cfg.verifySsl), keepAlive: true })
      : new http.Agent({ keepAlive: true });
  }

  /** Ends the session: drops the keep-alive connections; pending requests are discarded. */
  close() {
    this.closed = true;
    this.loginPromise = null;
    this.agent.destroy();
  }

  /** Base URL of DSM, e.g. `http://nas:5000`. */
  get origin() {
    const scheme = this.cfg.https ? 'https' : 'http';
    return `${scheme}://${this.cfg.host}:${this.cfg.port || DEFAULT_PORTS[scheme]}`;
  }

  /** Throws if the session was closed while a request was running (its result is outdated). */
  assertOpen() {
    if (this.closed) {
      throw new Error('Surveillance Station session closed by a configuration change');
    }
  }

  /**
   * Low-level request. Resolves with the raw response so that JSON, images and endless MJPEG streams can
   * all be handled by the caller.
   *
   * @param {string} pathname path, optionally with a query
   * @param {Record<string, unknown>} [params] query parameters (GET) or form fields (POST)
   * @param {{post?: boolean, timeout?: number}} [options] `timeout`: socket idle time in ms
   * @returns {Promise<import('node:http').IncomingMessage>}
   * @throws {LocalizedError} when DSM is unreachable or does not answer in time
   */
  open(pathname, params = {}, { post = false, timeout = REQUEST_TIMEOUT_MS } = {}) {
    return new Promise((resolve, reject) => {
      const body = new URLSearchParams(params).toString();
      const url = new URL(this.origin + pathname);
      if (!post && body) {
        url.search = body;
      }
      const headers = post ? { 'Content-Type': 'application/x-www-form-urlencoded', 'Content-Length': Buffer.byteLength(body) } : {};
      const lib = this.cfg.https ? https : http;
      const req = lib.request(url, { method: post ? 'POST' : 'GET', agent: this.agent, timeout, headers }, resolve);
      req.on('timeout', () => req.destroy(new LocalizedError('synology.timeout')));
      req.on('error', (err) => {
        reject(err instanceof LocalizedError ? err : new LocalizedError('synology.unreachable', { error: err.message }, { cause: err }));
      });
      if (post) {
        req.write(body);
      }
      req.end();
    });
  }

  /**
   * Request whose answer is JSON (every Web API method except images and streams).
   *
   * @param {string} pathname path, optionally with a query
   * @param {Record<string, unknown>} [params] query parameters (GET) or form fields (POST)
   * @param {{post?: boolean, timeout?: number}} [options] see {@link DsmSession#open}
   * @throws {LocalizedError} when the answer is no JSON (e.g. a proxy error page)
   */
  async json(pathname, params, options) {
    const res = await this.open(pathname, params, options);
    const text = (await readBody(res)).toString('utf8');
    try {
      return JSON.parse(text);
    } catch {
      throw new LocalizedError('synology.unexpectedResponse', { status: res.statusCode });
    }
  }

  /**
   * Discovers paths and versions of the APIs used by the app (SYNO.API.Info).
   *
   * @throws {LocalizedError} when the station does not answer properly or Surveillance Station is missing
   */
  async loadApis() {
    const res = await this.json('/webapi/query.cgi', { api: 'SYNO.API.Info', version: 1, method: 'Query', query: APIS.join(',') });
    this.assertOpen();
    if (!res.success) {
      throw new LocalizedError('synology.apiInfoFailed');
    }
    if (!res.data?.[CAMERA_API]) {
      throw new LocalizedError('synology.notInstalled');
    }
    this.apis = res.data;
  }

  /**
   * Path and version range of an API.
   *
   * @param {string} name e.g. `SYNO.SurveillanceStation.Camera`
   * @returns {{path: string, max: number, min: number}}
   * @throws {LocalizedError} when the station does not offer the API
   */
  api(name) {
    const info = this.apis?.[name];
    if (!info) {
      throw new LocalizedError('synology.apiNotOffered', { api: name });
    }
    return { path: `/webapi/${info.path}`, max: info.maxVersion, min: info.minVersion };
  }

  /**
   * Logs in and stores the session id. Concurrent callers (camera refresh, event poll, snapshots,
   * streams) share one login request: parallel logins would open several sessions and could replay a
   * one-time code.
   *
   * @returns {Promise<void>}
   * @throws {LocalizedError} see {@link loginError}
   */
  login() {
    if (this.loginPromise) {
      return this.loginPromise;
    }
    const promise = this.#login().finally(() => {
      if (this.loginPromise === promise) {
        this.loginPromise = null;
      }
    });
    this.loginPromise = promise;
    return promise;
  }

  /** Forgets the login, so the next request logs in anew (after a failed request). */
  dropLogin() {
    this.sid = null;
  }

  /** One login request (see {@link login}). */
  async #login() {
    if (!this.apis) {
      await this.loadApis();
    }
    const auth = this.api('SYNO.API.Auth');
    const otp = this.otp;
    const res = await this.json(auth.path, loginParams(this.cfg, { version: auth.max, otp }), { post: true });
    this.assertOpen();
    // a one-time code is valid only once: it is never sent again, whether DSM accepted it or not
    this.otp = null;
    if (!res.success) {
      throw loginError(res.error?.code);
    }
    if (otp && res.data?.did) {
      this.cfg.deviceId = res.data.did;
      this.onDeviceId(res.data.did);
    }
    this.sid = res.data.sid;
  }

  /**
   * Runs `attempt` with a valid session and repeats it once after a new login if the session had expired.
   *
   * @template T
   * @param {() => Promise<{ok: T}|{code: number|undefined}>} attempt one request: its data or its API error code
   * @param {(code: number|undefined) => Error} failure the error of a final failure
   * @returns {Promise<T>}
   */
  async withSession(attempt, failure) {
    if (!this.sid) {
      await this.login();
    }
    let result = await attempt();
    if (!('ok' in result) && SESSION_ERRORS.has(result.code)) {
      await this.login();
      result = await attempt();
    }
    if ('ok' in result) {
      return result.ok;
    }
    throw failure(result.code);
  }

  /**
   * Calls a JSON method of the Web API (logs in first and again after an expired session).
   *
   * @param {string} apiName e.g. `SYNO.SurveillanceStation.Camera`
   * @param {string} method e.g. `List`
   * @param {Record<string, unknown>} [params]
   * @param {number} [version] wanted version; capped at the highest one the station offers
   * @returns {Promise<unknown>} the `data` of the answer
   * @throws {LocalizedError} when the station rejects the request
   */
  call(apiName, method, params = {}, version) {
    return this.withSession(
      async () => {
        const api = this.api(apiName);
        const res = await this.json(api.path, {
          api: apiName,
          method,
          version: Math.min(api.max, version ?? api.max),
          _sid: this.sid,
          ...params,
        });
        return res.success ? { ok: res.data } : { code: res.error?.code };
      },
      (code) => new LocalizedError('synology.requestFailed', { request: `${apiName}.${method}`, code }),
    );
  }
}
