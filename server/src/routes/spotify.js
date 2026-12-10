/**
 * Spotify Connect routes: playback state and commands, search, playlists, devices, queue, recently played,
 * and the OAuth login of the user's own Spotify app (login, callback, logout).
 *
 *   GET  /api/spotify                    player state, position advanced to this moment
 *   POST /api/spotify/command            `{ action, …params }` (see spotify/commands.js)
 *   GET  /api/spotify/search?q=          tracks, albums, artists and playlists
 *   GET  /api/spotify/playlists|devices|queue|recent
 *   GET  /api/spotify/login?origin=      redirect to Spotify's consent page
 *   GET  /api/spotify/callback           Spotify's redirect back; stores the login
 *   POST /api/spotify/logout             forgets the login
 *   GET  /api/spotify/demo-cover/:n      covers of the demo catalogue (SVG)
 *
 * Everything goes through the SpotifyService (spotify/service.js). Errors are answered as `{ error }` in the
 * language of the request; login and callback redirect to the settings page with the outcome instead.
 */
import { LocalizedError, errorText } from '../i18n/index.js';

/** How long browsers may cache a demo cover (seconds). */
const DEMO_COVER_MAX_AGE_S = 86400;

/**
 * Registers the Spotify routes.
 *
 * @param {import('express').Express} app
 * @param {import('./index.js').ApiDeps} deps uses `store`, `spotify`, `broadcast` and `demoCoverSvg`
 */
export function registerSpotifyRoutes(app, { store, spotify, broadcast, demoCoverSvg }) {
  /**
   * JSON answer of a Spotify call; client errors keep their status (and Retry-After), the rest is a 502.
   *
   * @param {(req: import('express').Request) => unknown} fn the Spotify call; its (awaited) result is the answer
   * @returns {(req: import('express').Request, res: import('express').Response) => Promise<void>} route handler
   */
  const spotifyJson = (fn) => async (req, res) => {
    try {
      res.json(await fn(req));
    } catch (err) {
      if (err.retryAfter) {
        res.set('Retry-After', String(err.retryAfter));
      }
      res.status(err.status >= 400 && err.status < 500 ? err.status : 502).json({ error: errorText(err) });
    }
  };

  /** Applies a changed login: the service reconnects and every browser reloads its settings. */
  const loginChanged = () => {
    spotify.configure(store.effective.spotify, { demo: store.isDemo });
    broadcast({ t: 'config' });
  };

  /**
   * Back to the Spotify tab of the settings; baseUrl keeps the mount prefix of the web extension (/homeapp).
   *
   * @param {import('express').Request} req the request
   * @param {import('express').Response} res the response
   * @param {Record<string, string>} params query parameters reporting the outcome (e.g. `{spotify: 'connected'}`)
   */
  const backToSettings = (req, res, params) =>
    res.redirect(`${req.baseUrl}/?${new URLSearchParams({ tab: 'spotify', ...params })}#settings`);

  /**
   * Redirect that reports a failed login with its text in the language of the request.
   *
   * @param {import('express').Request} req the request
   * @param {import('express').Response} res the response
   * @param {unknown} err the error of the login
   */
  const loginFailed = (req, res, err) => backToSettings(req, res, { spotify: 'error', message: errorText(err).format(req.locale) });

  app.get('/api/spotify', (_req, res) => res.json(spotify.current()));

  app.post(
    '/api/spotify/command',
    spotifyJson(async (req) => {
      const { action, ...params } = req.body || {};
      await spotify.command(String(action || ''), params);
      return { ok: true };
    }),
  );
  app.get(
    '/api/spotify/search',
    spotifyJson((req) => spotify.search(req.query.q)),
  );
  app.get(
    '/api/spotify/playlists',
    spotifyJson(() => spotify.playlists()),
  );
  app.get(
    '/api/spotify/devices',
    spotifyJson(() => spotify.devices()),
  );
  app.get(
    '/api/spotify/queue',
    spotifyJson(() => spotify.queue()),
  );
  app.get(
    '/api/spotify/recent',
    spotifyJson(() => spotify.recent()),
  );

  app.get('/api/spotify/login', (req, res) => {
    try {
      res.redirect(spotify.startLogin(store.effective.spotify.clientId, req.query.origin, Date.now(), req.baseUrl));
    } catch (err) {
      loginFailed(req, res, err);
    }
  });

  app.get('/api/spotify/callback', async (req, res) => {
    try {
      const login = await spotify.finishLogin(req.query);
      if (login.clientId !== store.effective.spotify.clientId) {
        throw new LocalizedError('spotify.clientIdChanged');
      }
      store.setSpotifyAuth({ refreshToken: login.refreshToken, account: login.account });
      loginChanged();
      backToSettings(req, res, { spotify: 'connected' });
    } catch (err) {
      console.warn(`[Spotify] login failed: ${err.message}`);
      if (err.cause) {
        console.warn(err.cause);
      }
      loginFailed(req, res, err);
    }
  });

  app.post('/api/spotify/logout', (_req, res) => {
    store.setSpotifyAuth({ refreshToken: '', account: '' });
    loginChanged();
    res.json({ ok: true });
  });

  app.get('/api/spotify/demo-cover/:n', (req, res) => {
    res.set('Cache-Control', `public, max-age=${DEMO_COVER_MAX_AGE_S}`).type('image/svg+xml').send(demoCoverSvg(req.params.n));
  });
}
