/**
 * One connection to a Frigate NVR for one configuration: HTTP(S) transport and the optional login.
 *
 * Frigate serves its API on two ports: 5000 inside the trusted network without login, and 8971 over HTTPS
 * with a login. With a user name and password the connection logs in through `POST /api/login`, keeps the
 * `frigate_token` Frigate answers with and sends it as bearer token. When Frigate answers 401 (token
 * expired) the request logs in again and is repeated once; concurrent callers share one login.
 *
 * The Frigate client (client.js) creates a new connection whenever the configuration changes and closes the
 * old one, so results of a request started for an older configuration cannot overwrite the current state.
 */
import http from 'node:http';
import https from 'node:https';
import { LocalizedError } from '../i18n/index.js';
import { FRIGATE_PORTS } from './config.js';

const REQUEST_TIMEOUT_MS = 10000;
/** Name of the cookie that carries the login token of Frigate. */
const TOKEN_COOKIE = /(?:^|;\s*)frigate_token=([^;]+)/;

/**
 * An error that does not go away by retrying (missing or wrong login): the client stops trying until the
 * configuration is saved again.
 *
 * @param {string} key catalog key
 * @returns {LocalizedError & {fatal: true}}
 */
const fatalError = (key) => Object.assign(new LocalizedError(key), { fatal: true });

/**
 * Reads a complete response body into a Buffer.
 *
 * @param {import('node:http').IncomingMessage} res response stream
 * @returns {Promise<Buffer>}
 */
export async function readBody(res) {
  const chunks = [];
  for await (const chunk of res) {
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

/** Connection and login to one Frigate (see the file comment). */
export class FrigateConnection {
  /**
   * @param {{host: string, port?: number, https?: boolean, verifySsl?: boolean, username?: string,
   *   password?: string}} cfg `frigate` section of the configuration
   */
  constructor(cfg) {
    this.cfg = cfg;
    /** Login token of Frigate (null: not logged in). */
    this.token = null;
    /** Login in flight, shared by concurrent callers. */
    this.loginPromise = null;
    this.closed = false;
    this.agent = cfg.https
      ? new https.Agent({ rejectUnauthorized: Boolean(cfg.verifySsl), keepAlive: true })
      : new http.Agent({ keepAlive: true });
  }

  /** Ends the connection: drops the keep-alive connections; pending results are discarded. */
  close() {
    this.closed = true;
    this.loginPromise = null;
    this.agent.destroy();
  }

  /** Base URL of Frigate, e.g. `http://frigate:5000`. */
  get origin() {
    const scheme = this.cfg.https ? 'https' : 'http';
    return `${scheme}://${this.cfg.host}:${this.cfg.port || FRIGATE_PORTS[scheme]}`;
  }

  /** True if user name and password are set, so a 401 can be answered with a login. */
  get canLogin() {
    return Boolean(this.cfg.username && this.cfg.password);
  }

  /** Throws if the connection was closed while a request was running (its result is outdated). */
  assertOpen() {
    if (this.closed) {
      throw new Error('Frigate connection closed by a configuration change');
    }
  }

  /**
   * Low-level request. Resolves with the raw response so that JSON, images and endless MJPEG streams can
   * all be handled by the caller.
   *
   * @param {string} pathname path with query, already encoded
   * @param {{method?: string, body?: object, timeout?: number}} [options] `body` is sent as JSON,
   *   `timeout` is the socket idle time in ms
   * @returns {Promise<import('node:http').IncomingMessage>}
   * @throws {LocalizedError} when Frigate is unreachable or does not answer in time
   */
  open(pathname, { method = 'GET', body, timeout = REQUEST_TIMEOUT_MS } = {}) {
    return new Promise((resolve, reject) => {
      const payload = body === undefined ? null : JSON.stringify(body);
      const headers = {};
      if (payload !== null) {
        headers['Content-Type'] = 'application/json';
        headers['Content-Length'] = Buffer.byteLength(payload);
      }
      if (this.token) {
        headers.Authorization = `Bearer ${this.token}`;
      }
      const lib = this.cfg.https ? https : http;
      const req = lib.request(new URL(this.origin + pathname), { method, agent: this.agent, timeout, headers }, resolve);
      req.on('timeout', () => req.destroy(new LocalizedError('frigate.timeout')));
      req.on('error', (err) => {
        reject(err instanceof LocalizedError ? err : new LocalizedError('frigate.unreachable', { error: err.message }, { cause: err }));
      });
      if (payload !== null) {
        req.write(payload);
      }
      req.end();
    });
  }

  /**
   * GET with login: a 401 logs in (if user name and password are set) and repeats the request once.
   *
   * @param {string} pathname path with query, already encoded
   * @param {{timeout?: number}} [options] socket idle time in ms
   * @returns {Promise<import('node:http').IncomingMessage>} the response; a 401 is turned into an error
   * @throws {LocalizedError} `frigate.loginRequired` (fatal) when Frigate wants a login that is not set up
   */
  async get(pathname, options = {}) {
    let res = await this.open(pathname, options);
    this.assertOpen();
    if (res.statusCode === 401 && this.canLogin) {
      res.resume();
      await this.login();
      res = await this.open(pathname, options);
      this.assertOpen();
    }
    if (res.statusCode === 401) {
      res.resume();
      throw fatalError(this.canLogin ? 'frigate.wrongCredentials' : 'frigate.loginRequired');
    }
    return res;
  }

  /**
   * GET that answers JSON.
   *
   * @param {string} pathname path with query, already encoded
   * @returns {Promise<unknown>} the parsed answer
   * @throws {LocalizedError} on errors of the transport, an HTTP status other than 200 or invalid JSON
   */
  async json(pathname) {
    const res = await this.get(pathname);
    const body = await readBody(res);
    this.assertOpen();
    if (res.statusCode !== 200) {
      throw new LocalizedError('frigate.unexpectedResponse', { status: res.statusCode });
    }
    try {
      return JSON.parse(body.toString('utf8'));
    } catch {
      throw new LocalizedError('frigate.unexpectedResponse', { status: res.statusCode });
    }
  }

  /**
   * Logs in with user name and password; concurrent callers share one login.
   *
   * @returns {Promise<void>}
   * @throws {LocalizedError} `frigate.wrongCredentials` (fatal) for a rejected login, other errors of the transport
   */
  login() {
    this.loginPromise ??= this.#login().finally(() => {
      this.loginPromise = null;
    });
    return this.loginPromise;
  }

  /** The login request itself (see {@link login}). */
  async #login() {
    this.token = null;
    const res = await this.open('/api/login', { method: 'POST', body: { user: this.cfg.username, password: this.cfg.password } });
    res.resume();
    this.assertOpen();
    if (res.statusCode === 401 || res.statusCode === 403) {
      throw fatalError('frigate.wrongCredentials');
    }
    const cookies = [res.headers['set-cookie'] ?? []].flat();
    const token = cookies.map((cookie) => TOKEN_COOKIE.exec(cookie)?.[1]).find(Boolean);
    if (res.statusCode !== 200 || !token) {
      throw new LocalizedError('frigate.loginFailed', { status: res.statusCode });
    }
    this.token = token;
  }
}
