/**
 * Spotify Connect routes: playback state and commands, search, playlists, devices, queue, recently played,
 * and the OAuth login of the user's own Spotify app (login, callback, logout).
 */
import { LocalizedError, errorText } from '../i18n/index.js';

/**
 * @param {import('express').Express} app
 * @param {import('./index.js').ApiDeps} deps
 */
export function registerSpotifyRoutes(app, { store, spotify, broadcast, demoCoverSvg }) {
  /** JSON answer of a Spotify call; client errors keep their status (and Retry-After), the rest is a 502. */
  const spotifyJson = (fn) => async (req, res) => {
    try {
      res.json(await fn(req));
    } catch (err) {
      if (err.retryAfter) res.set('Retry-After', String(err.retryAfter));
      res.status(err.status >= 400 && err.status < 500 ? err.status : 502).json({ error: errorText(err) });
    }
  };

  /** Applies a changed login: the service reconnects and every browser reloads its settings. */
  const loginChanged = () => {
    spotify.configure(store.effective.spotify, { demo: store.isDemo });
    broadcast({ t: 'config' });
  };

  app.get('/api/spotify', (_req, res) => res.json(spotify.current()));

  app.post(
    '/api/spotify/command',
    spotifyJson(async (req) => {
      const { action, ...params } = req.body || {};
      await spotify.command(String(action || ''), params);
      return { ok: true };
    }),
  );
  app.get('/api/spotify/search', spotifyJson((req) => spotify.search(req.query.q)));
  app.get('/api/spotify/playlists', spotifyJson(() => spotify.playlists()));
  app.get('/api/spotify/devices', spotifyJson(() => spotify.devices()));
  app.get('/api/spotify/queue', spotifyJson(() => spotify.queue()));
  app.get('/api/spotify/recent', spotifyJson(() => spotify.recent()));

  // back to the settings page of the app; baseUrl keeps the mount prefix of the web extension (/homeapp)
  const backToSettings = (req, res, params) => res.redirect(`${req.baseUrl}/?${new URLSearchParams({ tab: 'spotify', ...params })}#settings`);

  app.get('/api/spotify/login', (req, res) => {
    try {
      res.redirect(spotify.startLogin(store.effective.spotify.clientId, req.query.origin, Date.now(), req.baseUrl));
    } catch (err) {
      backToSettings(req, res, { spotify: 'error', message: errorText(err).format(req.locale) });
    }
  });

  app.get('/api/spotify/callback', async (req, res) => {
    try {
      const login = await spotify.finishLogin(req.query);
      if (login.clientId !== store.effective.spotify.clientId) throw new LocalizedError('spotify.clientIdChanged');
      store.setSpotifyAuth({ refreshToken: login.refreshToken, account: login.account });
      loginChanged();
      backToSettings(req, res, { spotify: 'connected' });
    } catch (err) {
      console.warn(`[Spotify] login failed: ${err.message}`);
      if (err.cause) console.warn(err.cause);
      backToSettings(req, res, { spotify: 'error', message: errorText(err).format(req.locale) });
    }
  });

  app.post('/api/spotify/logout', (_req, res) => {
    store.setSpotifyAuth({ refreshToken: '', account: '' });
    loginChanged();
    res.json({ ok: true });
  });

  app.get('/api/spotify/demo-cover/:n', (req, res) => {
    res.set('Cache-Control', 'public, max-age=86400').type('image/svg+xml').send(demoCoverSvg(req.params.n));
  });
}
