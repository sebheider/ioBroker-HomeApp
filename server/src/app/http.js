/**
 * The HTTP application: the endpoints without login (health, camera webhook, kiosk agents), the external
 * modules, the API of the app (routes/) and the files of the frontend.
 *
 * Inside ioBroker the web adapter authenticates every request before it reaches this app (its login, or
 * its default user when authentication is off). Only the token-protected endpoints of {@link createApp}'s
 * `publicRouter` are handed over in front of that login (see `publicRoutes()` in lib/web.js).
 */
import fs from 'node:fs';
import path from 'node:path';
import express from 'express';
import { blockForeignWrites, safeEqual } from '../auth.js';
import { discover } from '../discovery.js';
import { registerExtensionRoutes } from '../extensions.js';
import { localizeResponses } from '../i18n/index.js';
import { registerKioskReport } from '../kiosk.js';
import { normalizeKind } from '../motion.js';
import { buildFixScript, controlIds } from '../permissions.js';
import { kindPopupAllowed } from '../popup-rules.js';
import { registerApiRoutes } from '../routes/index.js';
import { fail } from '../routes/respond.js';
import { demoCoverSvg } from '../spotify.js';
import { demoForecast, validCoords } from '../weather.js';

// The start page, the service worker and the manifest must always be revalidated (app updates).
const NO_CACHE = /(index\.html|sw\.js|manifest\.webmanifest)$/;

/**
 * Creates the express application.
 *
 * The routes without login live on a router of their own, exposed as `app.publicRouter`: inside ioBroker,
 * lib/web.js hands exactly these requests to it in front of the login of the web adapter (`publicRoutes()`),
 * while everything else keeps going through that login.
 *
 * @param {ReturnType<import('./context.js').createContext>} ctx
 * @param {{broadcast: (msg: object) => void, publicDir: string, wsToken?: () => string,
 *   userOf?: (req: import('express').Request) => string|undefined}} opts
 *   `publicDir` holds the built frontend, `wsToken` issues a one-time ticket for the WebSocket (see live.js),
 *   `userOf` names the ioBroker user whose rights apply to the writes of a request
 * @returns {import('express').Express & {publicRouter: import('express').Router}}
 */
export function createApp(ctx, { broadcast, publicDir, wsToken, userOf }) {
  const { store, extensions, motion, kiosk } = ctx;
  const app = express();
  app.disable('x-powered-by');
  // every JSON answer renders its localized texts in the language of the request (see i18n/index.js)
  const localize = localizeResponses();
  app.use(localize);

  // (named publicRouter: express 4 apps have a throwing `router` getter)
  const publicRouter = express.Router();
  // inside ioBroker, lib/web.js calls the public router directly (without the app's middleware above)
  publicRouter.use(localize);
  // parses here so the public routes also get a body when called directly; a second parser skips parsed bodies
  publicRouter.use(express.json({ limit: '1mb' }));

  publicRouter.get('/api/health', (_req, res) => res.json({ ok: true }));

  // Surveillance Station action rules call this without credentials, protected by the webhook token.
  //   /api/webhook/motion/<camera>?token=..            normal motion detection
  //   /api/webhook/people/<camera>?token=..            advanced detection (people)
  //   /api/webhook/motion/<camera>?token=..&type=people  same as the line above
  // <camera> is the camera id (e.g. 21) or its name (e.g. Terrasse).
  publicRouter.all('/api/webhook/:kind(motion|people)/:camera', (req, res) => {
    if (!safeEqual(String(req.query.token || ''), store.raw.webhookToken)) return fail(res, 403, 'api.invalidToken');
    const wanted = String(req.params.camera).trim().toLowerCase();
    const cam = ctx.cameraList().find((c) => c.id === wanted || c.name.toLowerCase() === wanted);
    if (!cam && !/^\d+$/.test(wanted)) return fail(res, 404, 'cameras.unknownCamera');
    const kind = req.params.kind === 'people' ? 'people' : normalizeKind(req.query.type);
    const fired = motion.trigger({ cameraId: cam ? cam.id : wanted, source: 'Webhook', kind });
    res.json({ ok: true, fired, kind });
  });

  // The Raspberry Pi agents of the wall displays report their sensors with the kiosk token (see kiosk-agent/).
  registerKioskReport(publicRouter, { hub: kiosk, getToken: () => store.raw.kioskToken, getSettings: () => store.effective.kiosk });

  app.use(publicRouter);
  app.publicRouter = publicRouter;

  // other web sites and the sandboxed pages of external modules must not change anything
  app.use(blockForeignWrites);

  registerExtensionRoutes(app, { registry: extensions, onChange: () => store.extensionsChanged() });

  registerApiRoutes(app, {
    store,
    getSource: () => ctx.source,
    userOf,
    extensionManifests: () => extensions.manifests(),
    demo: ctx.demo,
    history: ctx.history,
    weather: ctx.weather,
    validCoords,
    demoForecast,
    discover,
    controlIds,
    buildFixScript,
    cameraList: ctx.cameraList,
    alerts: ctx.alerts,
    motion,
    printer: ctx.printer,
    spotify: ctx.spotify,
    surveillance: ctx.surveillance,
    kindPopupAllowed,
    statusPayload: ctx.statusPayload,
    broadcast,
    demoCoverSvg,
    kiosk,
    waste: ctx.waste,
    ventilation: ctx.ventilation,
    allAlerts: ctx.allAlerts,
    pushover: ctx.pushover,
    wsToken,
  });

  // unknown API paths answer with JSON instead of the SPA fallback below
  app.use('/api', (_req, res) => fail(res, 404, 'api.notFound'));

  // Frontend: static files with an SPA fallback so that reloading any view works.
  if (fs.existsSync(publicDir)) {
    app.use(express.static(publicDir, { maxAge: '1h', setHeaders: (r, f) => NO_CACHE.test(f) && r.setHeader('Cache-Control', 'no-cache') }));
    app.get('*', (_req, res) => res.sendFile(path.join(publicDir, 'index.html')));
  }
  return app;
}
