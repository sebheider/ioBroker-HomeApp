/**
 * The Spotify service: runs the player source (the Web API of a connected account, or the demo player),
 * polls the playback state, executes commands and handles the login.
 *
 * Data flow: app/apply-config.js calls {@link SpotifyService#configure} with the `spotify` section; the
 * service polls the source and emits `data` (pushed to the browsers by app/events.js), `status` (part of the
 * status payload) and `token` (a rotated refresh token, stored by app/events.js). routes/spotify.js serves the
 * state, commands, search, lists and the login through it. Errors are SpotifyErrors with localized texts;
 * the `error` field of the state is a localized text rendered per receiver (see i18n/index.js).
 */
import crypto from 'node:crypto';
import { EventEmitter } from 'node:events';
import { errorText, tr } from '../i18n/index.js';
import { trimText } from '../util/text.js';
import * as timers from '../util/timers.js';
import { ACCOUNTS, API, SpotifyError, spotifyFetch, spotifyMessage } from './api.js';
import { optimistic, sanitizeCommand } from './commands.js';
import { sanitizeSpotify } from './config.js';
import { DemoSpotifySource } from './demo.js';
import { authorizeUrl, pkcePair, redirectUriFor } from './login.js';
import { findDevice, normalizePlayback } from './normalize.js';
import { SpotifyWebSource } from './web-source.js';

/** How long a started login may take until Spotify redirects back. */
const LOGIN_TTL_MS = 10 * 60000;
/** Poll interval while nothing is active (at least). */
const IDLE_POLL_MS = 10000;
/** Pause after a failed read (unless Spotify asks for a longer one). */
const ERROR_RETRY_MS = 15000;
/** Next poll after a command: soon, so the real state replaces the optimistic one; volume changes settle slower. */
const AFTER_COMMAND_MS = 600;
const AFTER_VOLUME_MS = 1500;
/** Bytes of the random `state` of a login. */
const LOGIN_STATE_BYTES = 16;

/**
 * Whether two (possibly localized) texts differ; localized texts are compared by their rendering.
 *
 * @param {string|import('../i18n/index.js').I18nText|null} [a] previous text
 * @param {string|import('../i18n/index.js').I18nText|null} [b] new text
 */
const textChanged = (a, b) => JSON.stringify(a ?? null) !== JSON.stringify(b ?? null);

/**
 * Whether the configuration describes a connected account.
 *
 * @param {object} cfg sanitized `spotify` section of the configuration
 */
const isConnected = (cfg) => Boolean(cfg.enabled && cfg.clientId && cfg.refreshToken);

/**
 * Text of a failed read for the state: the error's localized text, "Spotify not reachable." without one.
 *
 * @param {unknown} err error of the read (usually a SpotifyError)
 */
const readErrorText = (err) => (err?.text || err?.message ? errorText(err) : tr('spotify.notReachable'));

/**
 * Polls the playback state and executes commands. Events:
 *   - `data`    playback state for the browsers (only when something changed)
 *   - `status`  connection changed (for the status payload)
 *   - `token`   Spotify issued a new refresh token (to be stored)
 */
export class SpotifyService extends EventEmitter {
  /** @param {{fetchImpl?: typeof fetch, retryDelay?: number}} [opts] injectable for tests */
  constructor({ fetchImpl, retryDelay } = {}) {
    super();
    this.fetchImpl = fetchImpl ?? ((...a) => fetch(...a));
    this.retryDelay = retryDelay;
    this.request = (url, init) => spotifyFetch(this.fetchImpl, url, init, { retryDelay });
    this.cfg = sanitizeSpotify();
    this.source = null;
    this.demo = false;
    this.key = null;
    this.timer = null;
    /** Bumped on every stop; polls and token renewals of an older configuration are dropped. */
    this.generation = 0;
    /** Bumped on every poll and command; an outdated read is dropped. */
    this.pollSeq = 0;
    /** Time of the last successful read (base of {@link SpotifyService#current}). */
    this.readAt = 0;
    /** Running logins: state -> { verifier, redirectUri, clientId, ts }. */
    this.logins = new Map();
    this.data = this.baseData();
  }

  /**
   * Identity of a configuration: only a change of this key replaces the source.
   *
   * @param {object} cfg sanitized `spotify` section of the configuration
   * @param {boolean} demo whether the app runs in demo mode
   */
  keyOf(cfg, demo) {
    return JSON.stringify([cfg.enabled, cfg.clientId, cfg.refreshToken, !isConnected(cfg) && demo]);
  }

  /**
   * Applies the configuration; a new connection is only made when the account changes, so saving other
   * settings does not interrupt anything.
   *
   * @param {object} cfg `spotify` section of the configuration
   * @param {{demo?: boolean}} [opts] demo mode: a simulated player unless an account is connected
   * @returns {boolean} whether the source was replaced
   */
  configure(cfg, { demo = false } = {}) {
    const next = sanitizeSpotify(cfg);
    const key = this.keyOf(next, demo);
    this.cfg = next;
    if (key === this.key) {
      this.update({ account: this.accountName() });
      return false;
    }
    const real = isConnected(next);
    this.stop();
    this.key = key;
    this.demo = !real && demo;
    this.source = real ? this.webSource(next, demo) : this.demo ? new DemoSpotifySource() : null;
    this.authFailed = false;
    this.readAt = 0;
    this.data = this.baseData();
    this.emit('data', this.data);
    this.emit('status');
    if (this.source) {
      this.schedule(0);
    }
    return true;
  }

  /**
   * Web API source of the connected account; a rotated refresh token is taken over and reported.
   *
   * @param {object} cfg sanitized `spotify` section of the configuration
   * @param {boolean} demo whether the app runs in demo mode (part of the configuration key)
   */
  webSource(cfg, demo) {
    const gen = this.generation;
    return new SpotifyWebSource(cfg, {
      fetchImpl: this.fetchImpl,
      retryDelay: this.retryDelay,
      onRefreshToken: (token) => {
        // a renewal that finishes after a logout / another login must not bring the old account back
        if (gen !== this.generation) {
          return;
        }
        this.cfg.refreshToken = token;
        this.key = this.keyOf(this.cfg, demo);
        this.emit('token', token);
      },
    });
  }

  /** Stops polling and closes the source; the generation bump invalidates running polls. */
  stop() {
    timers.clearTimeout(this.timer);
    this.timer = null;
    this.generation++;
    this.source?.close();
    this.source = null;
  }

  /** Display name of the connected account ('Demo' for the demo player). */
  accountName() {
    return this.cfg.account || (this.demo ? 'Demo' : null);
  }

  /** Spotify is switched on (or the demo player runs) – the page belongs to the navigation. */
  get enabled() {
    return Boolean(this.source) || this.cfg.enabled;
  }

  /** Player state while nothing is known (disconnected, nothing playing). */
  baseData() {
    return {
      enabled: this.enabled,
      demo: this.demo,
      connected: false,
      error: this.cfg.enabled && !this.source ? tr('spotify.notConnectedSeeSettings') : null,
      account: this.accountName(),
      ...normalizePlayback(null),
      lastPlayingAt: 0,
      updatedAt: Date.now(),
    };
  }

  /** Connection info for the status payload. */
  status() {
    return { enabled: this.enabled, connected: this.data.connected, error: this.data.error, demo: this.demo, account: this.data.account };
  }

  /**
   * State with the position advanced to `now`: the last read is up to one poll interval old, and the
   * browsers count on from the moment a message arrives (bootstrap, GET /api/spotify, commands).
   *
   * @param {number} [now]
   */
  current(now = Date.now()) {
    const d = this.data;
    if (!d.playing || !this.readAt) {
      return d;
    }
    return { ...d, progress: Math.round(Math.min(d.progress + Math.max(0, now - this.readAt), d.track?.duration || Infinity)) };
  }

  /**
   * Merges `patch` into the state and emits `data` (and `status`) if something changed.
   *
   * @param {Record<string, unknown>} patch changed fields of the player state
   */
  update(patch) {
    const prev = this.data;
    const next = { ...prev, ...patch, updatedAt: prev.updatedAt };
    if (JSON.stringify(next) === JSON.stringify(prev)) {
      return;
    }
    next.updatedAt = Date.now();
    this.data = next;
    this.emit('data', next);
    if (prev.connected !== next.connected || textChanged(prev.error, next.error) || prev.account !== next.account) {
      this.emit('status');
    }
  }

  /**
   * Next poll in `ms` (replaces a planned one).
   *
   * @param {number} ms delay until the poll
   */
  schedule(ms) {
    timers.clearTimeout(this.timer);
    const gen = this.generation;
    this.timer = timers.setTimeout(async () => {
      const nextPollMs = await this.poll();
      if (gen === this.generation && this.source && nextPollMs != null) {
        this.schedule(nextPollMs);
      }
    }, ms);
    timers.unref(this.timer);
  }

  /**
   * Reads the playback state once.
   *
   * @param {number} [now]
   * @returns {Promise<number|null>} delay until the next poll (slower while paused or idle), null: stop
   *   polling (no source, outdated read, or a revoked login that needs a new one)
   */
  async poll(now = Date.now()) {
    const src = this.source;
    if (!src || this.authFailed) {
      return null;
    }
    const gen = this.generation;
    const seq = ++this.pollSeq;
    const every = this.cfg.pollSeconds * 1000;
    const outdated = () => gen !== this.generation || seq !== this.pollSeq;
    try {
      const state = await src.read(now);
      // an outdated read (configuration changed, a command or a newer poll since) neither applies nor reschedules
      if (outdated()) {
        return null;
      }
      this.readAt = now;
      const lastPlayingAt = state.playing ? now : this.data.lastPlayingAt;
      this.update({ ...state, connected: true, error: null, account: this.accountName(), lastPlayingAt });
      if (state.playing) {
        return every;
      }
      return state.active ? every * 2 : Math.max(every, IDLE_POLL_MS);
    } catch (err) {
      if (outdated()) {
        return null;
      }
      if (err.fatal) {
        this.authFailed = true;
      } // retried only after a new login
      this.update({ connected: false, error: readErrorText(err), playing: false });
      if (err.fatal) {
        return null;
      }
      return err.retryAfter ? err.retryAfter * 1000 : ERROR_RETRY_MS;
    }
  }

  /**
   * The active source.
   *
   * @throws {SpotifyError} 409 explaining why there is none (not connected yet / not set up)
   */
  require() {
    if (!this.source) {
      throw new SpotifyError(409, this.cfg.enabled ? 'spotify.notConnected' : 'spotify.notConfigured');
    }
    return this.source;
  }

  /**
   * Device for starting playback while nothing is active: the chosen device (amplifier), otherwise the
   * active or first available one.
   *
   * @returns {Promise<string>} device id
   * @throws {SpotifyError} 404 if no device is available
   */
  async targetDevice() {
    const devices = await this.require().devices();
    const usable = devices.filter((d) => !d.restricted);
    const dev = findDevice(usable, this.cfg.device) ?? usable.find((d) => d.active) ?? usable[0];
    if (!dev) {
      throw new SpotifyError(404, 'spotify.noDeviceAvailable');
    }
    return dev.id;
  }

  /**
   * Executes a command from the browser, shows its effect right away and reads the real state shortly after.
   *
   * @param {string} action see sanitizeCommand (commands.js)
   * @param {object} [params]
   * @throws {SpotifyError} invalid command (400), no source (409), no device (404) or an error of Spotify
   */
  async command(action, params = {}) {
    const src = this.require();
    const c = sanitizeCommand(action, params);
    if (c.action === 'play' && !c.deviceId && !this.data.active) {
      const deviceId = await this.targetDevice();
      // resuming on an idle device: hand playback over to it
      if (!c.uris && !c.contextUri) {
        Object.assign(c, { action: 'transfer', deviceId, play: true });
      } else {
        c.deviceId = deviceId;
      }
    }
    await src.command(c);
    // The source was replaced or stopped while the command ran (settings saved, adapter stopping):
    // its optimistic state and poll must not leak into the new configuration.
    if (src !== this.source) {
      return;
    }
    this.pollSeq++; // a read that started before the command is outdated
    // the pushed state carries the position of this moment (unless the command sets it itself)
    const now = Date.now();
    const progress = this.current(now).progress;
    this.readAt = now;
    this.update({ progress, ...optimistic(c, this.data, now) });
    this.schedule(c.action === 'volume' ? AFTER_VOLUME_MS : AFTER_COMMAND_MS);
  }

  /**
   * Searches tracks, albums, artists and playlists (empty query: empty result).
   *
   * @param {unknown} q search text from the browser
   */
  search(q) {
    const query = trimText(q, 200);
    return query ? this.require().search(query) : Promise.resolve({ tracks: [], albums: [], artists: [], playlists: [] });
  }

  /** Playlists of the account. */
  playlists() {
    return this.require().playlists();
  }

  /** Spotify Connect devices. */
  devices() {
    return this.require().devices();
  }

  /** Playback queue. */
  queue() {
    return this.require().queue();
  }

  /** Recently played tracks. */
  recent() {
    return this.require().recent();
  }

  /**
   * Starts a login: remembers verifier and redirect URI, returns the address of Spotify's consent page.
   *
   * @param {string} clientId client id of the user's Spotify app
   * @param {string} origin browser origin the callback has to return to
   * @param {number} [now] current time (for tests)
   * @param {string} [basePath] mount prefix of the app (see redirectUriFor)
   * @returns {string}
   * @throws {SpotifyError} 400 without a client id or with an invalid origin
   */
  startLogin(clientId, origin, now = Date.now(), basePath = '') {
    for (const [state, login] of this.logins) {
      if (now - login.ts > LOGIN_TTL_MS) {
        this.logins.delete(state);
      }
    }
    const id = trimText(clientId, 100);
    if (!id) {
      throw new SpotifyError(400, 'spotify.enterClientIdFirst');
    }
    const redirectUri = redirectUriFor(origin, basePath);
    if (!redirectUri) {
      throw new SpotifyError(400, 'spotify.invalidAppAddress');
    }
    const state = crypto.randomBytes(LOGIN_STATE_BYTES).toString('hex');
    const { verifier, challenge } = pkcePair();
    this.logins.set(state, { verifier, redirectUri, clientId: id, ts: now });
    return authorizeUrl({ clientId: id, redirectUri, state, challenge });
  }

  /**
   * Completes a login (callback of Spotify): exchanges the code for the tokens and reads the account name.
   *
   * @param {{code?: string, state?: string, error?: string}} query query of the callback
   * @param {number} [now]
   * @returns {Promise<{refreshToken: string, account: string, clientId: string}>}
   * @throws {SpotifyError} unknown / expired login, access denied, failed code exchange, refused account
   */
  async finishLogin({ code, state, error }, now = Date.now()) {
    const login = this.logins.get(String(state || ''));
    this.logins.delete(String(state || ''));
    if (!login || now - login.ts > LOGIN_TTL_MS) {
      throw new SpotifyError(400, 'spotify.loginTimedOut');
    }
    if (error === 'access_denied') {
      throw new SpotifyError(403, 'spotify.accessDenied');
    }
    if (error) {
      throw new SpotifyError(403, tr('spotify.authorizationError', { error: trimText(error, 100) }));
    }
    const tokens = await this.exchangeCode(login, code);
    return { refreshToken: tokens.refresh_token, account: await this.accountOf(tokens.access_token), clientId: login.clientId };
  }

  /**
   * Exchanges the one-time code of a login for the tokens.
   *
   * @param {{verifier: string, redirectUri: string, clientId: string, ts: number}} login the started login
   * @param {string|undefined} code one-time code from the callback
   * @throws {SpotifyError} 400 if Spotify refuses (with a hint when the redirect URI does not match)
   */
  async exchangeCode(login, code) {
    const res = await this.request(`${ACCOUNTS}/api/token`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        grant_type: 'authorization_code',
        code: String(code || ''),
        redirect_uri: login.redirectUri,
        client_id: login.clientId,
        code_verifier: login.verifier,
      }).toString(),
    });
    const tokens = await res.json().catch(() => ({}));
    if (res.ok && tokens.refresh_token) {
      return tokens;
    }
    const reason = tokens.error_description || tokens.error || res.status;
    const redirectMismatch = tokens.error === 'invalid_grant' && /redirect/i.test(tokens.error_description || '');
    throw new SpotifyError(400, tr(redirectMismatch ? 'spotify.loginFailedRedirectUri' : 'spotify.loginFailed', { reason }));
  }

  /**
   * Name of the account that logged in. Only a refused account (403) stops the login; without an answer
   * the name is simply not shown (it only appears in the settings).
   *
   * @param {string} accessToken access token of the new login
   * @returns {Promise<string>} '' if unknown
   * @throws {SpotifyError} 403 if the account may not use the app
   */
  async accountOf(accessToken) {
    try {
      const me = await this.request(`${API}/me`, { headers: { Authorization: `Bearer ${accessToken}` } });
      const profile = await me.json().catch(() => ({}));
      if (me.status === 403) {
        throw new SpotifyError(403, spotifyMessage(403, null, profile?.error?.message ?? String(profile?.error ?? '')));
      }
      return trimText(profile.display_name || profile.id, 100);
    } catch (err) {
      if (err instanceof SpotifyError && err.status === 403) {
        throw err;
      }
      return '';
    }
  }
}
