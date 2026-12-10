/**
 * Player source for a connected Spotify account: the Web API with the stored refresh token (the access token
 * is renewed automatically, a rotated refresh token is reported to be stored).
 *
 * The SpotifyService (service.js) polls {@link SpotifyWebSource#read} and forwards the browser's requests
 * (devices, search, playlists, queue, recently played, commands). Error answers become SpotifyErrors with a
 * localized text (see api.js); a revoked login is `fatal` (polling stops until a new login).
 */
import { tr } from '../i18n/index.js';
import { ACCOUNTS, API, SEARCH_LIMIT, SpotifyError, spotifyFetch, spotifyMessage } from './api.js';
import { list, normalizeDevices, normalizeItem, normalizePlayback, normalizeSearch, playlistCollection } from './normalize.js';

/** An access token is renewed this long before it expires. */
const TOKEN_RENEW_MARGIN_MS = 60000;
/** Lifetime of an access token if Spotify does not tell (seconds). */
const DEFAULT_TOKEN_LIFETIME_S = 3600;
/** Pause after a 429 answer without a Retry-After header (seconds). */
const DEFAULT_RETRY_AFTER_S = 5;
/** Playlists, queue entries and recently played tracks requested / passed on. */
const PLAYLIST_LIMIT = 50;
const QUEUE_MAX = 20;
const RECENT_LIMIT = 30;
const RECENT_MAX = 20;
/** Token errors that mean the login is gone for good. */
const REVOKED_ERRORS = new Set(['invalid_grant', 'invalid_client']);

/** Talks to the Web API with the stored refresh token. */
export class SpotifyWebSource {
  /**
   * @param {object} cfg sanitized `spotify` configuration (client id and refresh token)
   * @param {{fetchImpl?: typeof fetch, onRefreshToken?: (token: string) => void, retryDelay?: number}} [opts]
   *   `onRefreshToken` receives a rotated refresh token; `fetchImpl` and `retryDelay` are test hooks
   */
  constructor(cfg, { fetchImpl = (...a) => fetch(...a), onRefreshToken, retryDelay } = {}) {
    this.cfg = { ...cfg };
    this.fetch = (url, init) => spotifyFetch(fetchImpl, url, init, { retryDelay });
    this.onRefreshToken = onRefreshToken;
    this.access = null;
    this.expires = 0;
    this.refreshing = null;
  }

  /**
   * A valid access token; parallel callers share one renewal.
   *
   * @returns {Promise<string>}
   */
  token() {
    if (this.access && Date.now() < this.expires - TOKEN_RENEW_MARGIN_MS) {
      return Promise.resolve(this.access);
    }
    this.refreshing ??= this.refresh().finally(() => (this.refreshing = null));
    return this.refreshing;
  }

  /**
   * Exchanges the refresh token for an access token (Spotify may rotate the refresh token).
   *
   * @throws {SpotifyError} status 401; `fatal` when the login was revoked
   */
  async refresh() {
    const res = await this.fetch(`${ACCOUNTS}/api/token`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        grant_type: 'refresh_token',
        refresh_token: this.cfg.refreshToken,
        client_id: this.cfg.clientId,
      }).toString(),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      const revoked = REVOKED_ERRORS.has(data.error);
      const reason = data.error_description || data.error || res.status;
      const err = new SpotifyError(401, revoked ? 'spotify.loginExpiredOrRevoked' : tr('spotify.loginRenewalFailed', { reason }));
      err.fatal = revoked;
      throw err;
    }
    this.access = data.access_token;
    this.expires = Date.now() + (Number(data.expires_in) || DEFAULT_TOKEN_LIFETIME_S) * 1000;
    // PKCE refresh tokens may be rotated: the new one has to be stored
    if (data.refresh_token && data.refresh_token !== this.cfg.refreshToken) {
      this.cfg.refreshToken = data.refresh_token;
      this.onRefreshToken?.(data.refresh_token);
    }
    return this.access;
  }

  /**
   * Request to the Web API; a rejected access token is renewed once.
   *
   * @param {string} method
   * @param {string} path below the API base, e.g. `/me/player`
   * @param {{query?: Record<string, unknown>, body?: unknown}} [opts]
   * @returns {Promise<unknown>} the parsed answer, null for empty answers
   * @throws {SpotifyError} for error answers (`reason`, `retryAfter` on 429)
   */
  async call(method, path, { query, body } = {}) {
    for (let attempt = 0; ; attempt++) {
      const token = await this.token();
      const url = new URL(API + path);
      for (const [k, v] of Object.entries(query ?? {})) {
        if (v !== undefined && v !== null) {
          url.searchParams.set(k, String(v));
        }
      }
      const res = await this.fetch(url, {
        method,
        headers: { Authorization: `Bearer ${token}`, ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}) },
        body: body !== undefined ? JSON.stringify(body) : undefined,
      });
      if (res.status === 401 && attempt === 0) {
        this.access = null;
        continue;
      }
      const data = await readJson(res);
      if (res.ok) {
        return data;
      }
      throw apiError(res, data?.error);
    }
  }

  /** Current playback state (normalized). */
  async read() {
    return normalizePlayback(await this.call('GET', '/me/player', { query: { additional_types: 'episode' } }));
  }

  /** Spotify Connect devices. */
  async devices() {
    return normalizeDevices(await this.call('GET', '/me/player/devices'));
  }

  /**
   * Searches tracks, albums, artists and playlists.
   *
   * @param {string} q search text
   */
  async search(q) {
    return normalizeSearch(await this.call('GET', '/search', { query: { q, type: 'track,album,artist,playlist', limit: SEARCH_LIMIT } }));
  }

  /** Playlists of the account. */
  async playlists() {
    const r = await this.call('GET', '/me/playlists', { query: { limit: PLAYLIST_LIMIT } });
    return list(r?.items)
      .filter((p) => p.uri)
      .map(playlistCollection);
  }

  /** Playback queue. */
  async queue() {
    const r = await this.call('GET', '/me/player/queue');
    return list(r?.queue).map(normalizeItem).filter(Boolean).slice(0, QUEUE_MAX);
  }

  /** Recently played tracks, each one only once. */
  async recent() {
    const r = await this.call('GET', '/me/player/recently-played', { query: { limit: RECENT_LIMIT } });
    const seen = new Set();
    return list(r?.items)
      .map((i) => normalizeItem(i.track))
      .filter((t) => t && !seen.has(t.uri) && seen.add(t.uri))
      .slice(0, RECENT_MAX);
  }

  /**
   * Executes a sanitized command (see sanitizeCommand in commands.js).
   *
   * @param {object} c
   * @returns {Promise<unknown>} the (usually empty) answer
   */
  async command(c) {
    switch (c.action) {
      case 'play':
        return this.call('PUT', '/me/player/play', { query: c.deviceId ? { device_id: c.deviceId } : undefined, body: playBody(c) });
      case 'pause':
        return this.call('PUT', '/me/player/pause');
      case 'next':
        return this.call('POST', '/me/player/next');
      case 'previous':
        return this.call('POST', '/me/player/previous');
      case 'seek':
        return this.call('PUT', '/me/player/seek', { query: { position_ms: c.position } });
      case 'volume':
        return this.call('PUT', '/me/player/volume', { query: { volume_percent: c.volume } });
      case 'shuffle':
        return this.call('PUT', '/me/player/shuffle', { query: { state: c.state } });
      case 'repeat':
        return this.call('PUT', '/me/player/repeat', { query: { state: c.state } });
      case 'transfer':
        return this.call('PUT', '/me/player', { body: { device_ids: [c.deviceId], play: c.play } });
      case 'queue':
        return this.call('POST', '/me/player/queue', { query: { uri: c.uri } });
    }
  }

  /** Nothing to release (part of the source interface). */
  close() {}
}

/**
 * Body of a `play` command: tracks, a context with optional start track, or none (resume).
 *
 * @param {{uris?: string[], contextUri?: string, offsetUri?: string}} c sanitized `play` command
 */
function playBody(c) {
  if (c.uris) {
    return { uris: c.uris };
  }
  if (c.contextUri) {
    return { context_uri: c.contextUri, ...(c.offsetUri ? { offset: { uri: c.offsetUri } } : {}) };
  }
  return undefined;
}

/**
 * The JSON of an answer; null for empty answers (204) and anything that is no JSON.
 *
 * @param {Response} res answer of the Web API
 */
async function readJson(res) {
  const raw = res.status === 204 ? '' : await res.text();
  try {
    return raw ? JSON.parse(raw) : null;
  } catch {
    return null;
  }
}

/**
 * SpotifyError for an error answer (`error` is an object with message and reason, or a string).
 *
 * @param {Response} res error answer of the Web API
 * @param {{message?: string, reason?: string}|string|undefined} error `error` field of the answer
 */
function apiError(res, error) {
  const reason = error?.reason ?? null;
  const message = typeof error === 'string' ? error : (error?.message ?? '');
  const err = new SpotifyError(res.status, spotifyMessage(res.status, reason, message), { reason });
  if (res.status === 429) {
    err.retryAfter = Number(res.headers.get('retry-after')) || DEFAULT_RETRY_AFTER_S;
  }
  return err;
}
