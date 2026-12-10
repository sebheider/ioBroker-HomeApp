/**
 * Spotify login: authorization code flow with PKCE, so only the client id of the user's own Spotify app is
 * needed (no client secret).
 *
 * Flow: GET /api/spotify/login (routes/spotify.js) -> SpotifyService#startLogin builds the address of
 * Spotify's consent page ({@link authorizeUrl}) with a fresh verifier ({@link pkcePair}) -> Spotify
 * redirects back to `<app>/api/spotify/callback` ({@link redirectUriFor}) -> SpotifyService#finishLogin
 * exchanges the code for the refresh token.
 */
import crypto from 'node:crypto';
import { ACCOUNTS } from './api.js';

/** Everything the player page needs: read and control playback, the own playlists, recently played. */
export const SPOTIFY_SCOPES = [
  'user-read-playback-state',
  'user-modify-playback-state',
  'user-read-currently-playing',
  'playlist-read-private',
  'playlist-read-collaborative',
  'user-read-recently-played',
].join(' ');

/** Random bytes of the code verifier (48 bytes = 64 characters base64url, within the allowed 43 … 128). */
const VERIFIER_BYTES = 48;

/**
 * Random code verifier and its S256 challenge.
 *
 * @returns {{verifier: string, challenge: string}}
 */
export function pkcePair() {
  const verifier = crypto.randomBytes(VERIFIER_BYTES).toString('base64url');
  const challenge = crypto.createHash('sha256').update(verifier).digest('base64url');
  return { verifier, challenge };
}

/**
 * Redirect URI of HomeApp for the address the browser uses (`https://192.168.1.5:8082`).
 *
 * @param {string} origin origin reported by the browser (only scheme, host and port are used)
 * @param {string} [basePath] mount prefix of the app (`/homeapp` inside ioBroker.web, empty at the root, e.g.
 *   the development server). It must match the URI the settings page shows for registration in the Spotify
 *   dashboard (client `spotifyRedirectUri`), otherwise Spotify rejects the login with "INVALID_CLIENT:
 *   Invalid redirect URI".
 * @returns {string|null} null if the origin is invalid
 */
export function redirectUriFor(origin, basePath = '') {
  // only a plain path prefix is accepted; anything else would let the redirect point somewhere unexpected
  const base = /^(\/[\w.-]+)*$/.test(String(basePath)) ? String(basePath) : '';
  try {
    const u = new URL(String(origin));
    return u.protocol === 'https:' || u.protocol === 'http:' ? `${u.origin}${base}/api/spotify/callback` : null;
  } catch {
    return null;
  }
}

/**
 * Address of Spotify's consent page.
 *
 * @param {{clientId: string, redirectUri: string, state: string, challenge: string}} params `state`
 *   identifies the login when Spotify redirects back
 * @returns {string}
 */
export function authorizeUrl({ clientId, redirectUri, state, challenge }) {
  const params = new URLSearchParams({
    client_id: clientId,
    response_type: 'code',
    redirect_uri: redirectUri,
    scope: SPOTIFY_SCOPES,
    state,
    code_challenge_method: 'S256',
    code_challenge: challenge,
  });
  return `${ACCOUNTS}/authorize?${params}`;
}
