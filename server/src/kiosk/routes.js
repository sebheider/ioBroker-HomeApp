/**
 * HTTP endpoints of the kiosk agents. They are served without the login of the web adapter (see
 * `publicRoutes()` in lib/web.js): the agent authenticates with the kiosk token from the settings, as
 * `?token=` or `Authorization: Bearer <token>`. Agents have no language of their own; texts in the answers
 * are worded in the language of the request (`?lang=`, Accept-Language), i.e. usually the server language.
 */
import { safeEqual } from '../auth.js';
import { fail, sendError } from '../routes/respond.js';
import * as timers from '../util/timers.js';
import { MAX_STREAMS } from './hub.js';
import { sanitizeKiosk } from './settings.js';

/** Interval of the comment lines that keep an idle event stream open. */
const PING_MS = 25000;
/** Reconnect delay the event stream suggests to the agent (server-sent events `retry`). */
const RETRY_MS = 5000;

/**
 * Registers the agent routes:
 *   POST /api/kiosk/report  readings in, agent settings, the latest wake and `radar` (live radar wanted) out
 *   GET  /api/kiosk/events  server-sent events: `data: {id, reason, severity, title, ageMs}` per wake,
 *                           `data: {"type":"radar"}` when the radar page is opened
 *   POST /api/kiosk/radar   live radar frame `{id, radar}` in, `{ok, live}` out (live = keep sending)
 * A wrong or missing token is answered with 403 `{error: 'token'}` (a code, not a text: the agent logs
 * the status).
 *
 * @param {import('express').Express|import('express').Router} app
 * @param {{hub: import('./hub.js').KioskHub, getToken: () => string, getSettings: () => object, pingMs?: number}} deps
 */
export function registerKioskReport(app, { hub, getToken, getSettings, pingMs = PING_MS }) {
  const allowed = (req) => {
    const bearer = /^Bearer\s+(.+)$/i.exec(String(req.headers.authorization || ''))?.[1];
    const token = String(req.query.token || bearer || '');
    return Boolean(token) && safeEqual(token, getToken());
  };
  /**
   * Express middleware: lets only requests with the kiosk token through.
   *
   * @param {import('express').Request} req incoming request
   * @param {import('express').Response} res response (403 without a valid token)
   * @param {import('express').NextFunction} next continues with the route handler
   */
  const requireToken = (req, res, next) => (allowed(req) ? next() : res.status(403).json({ error: 'token' }));

  app.post('/api/kiosk/report', requireToken, (req, res) => {
    try {
      const id = hub.report(req.body, req.ip);
      res.json({ ok: true, id, settings: sanitizeKiosk(getSettings()), wake: hub.recentWake(), radar: hub.radarWatched });
    } catch (err) {
      sendError(res, err, 400);
    }
  });

  app.post('/api/kiosk/radar', requireToken, (req, res) => {
    const ok = hub.radar(req.body?.id, req.body?.radar);
    res.json({ ok, live: ok && hub.radarWatched });
  });

  let streams = 0;
  app.get('/api/kiosk/events', requireToken, (req, res) => {
    if (streams >= MAX_STREAMS) {
      return fail(res, 503, 'kiosk.tooManyConnections');
    }
    streams += 1;
    // X-Accel-Buffering: nginx must pass every event right away
    res.writeHead(200, {
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-cache, no-transform',
      Connection: 'keep-alive',
      'X-Accel-Buffering': 'no',
    });
    res.write(`retry: ${RETRY_MS}\n\n`);
    const event = (data) => res.write(`data: ${JSON.stringify(data)}\n\n`);
    const sendWake = (wake) => event({ ...wake, ageMs: 0 });
    // without an `id` older agents ignore it (they only know wakes)
    const askRadar = (on) => on && event({ type: 'radar' });
    const ping = timers.setInterval(() => res.write(': ping\n\n'), pingMs); // keeps proxies and the agent's read timeout happy
    hub.on('wake', sendWake);
    hub.on('radarWatch', askRadar);
    askRadar(hub.radarWatched);
    // `res` 'close' fires reliably once the client is gone (the request's own 'close' semantics
    // differ between Node versions); it is emitted exactly once, so the counter stays balanced.
    res.on('close', () => {
      streams -= 1;
      timers.clearInterval(ping);
      hub.off('wake', sendWake);
      hub.off('radarWatch', askRadar);
    });
  });
}
