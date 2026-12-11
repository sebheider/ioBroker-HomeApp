/**
 * The HTTP application: the endpoints without login (health, camera webhook, kiosk agents), the external
 * modules, the API of the app (routes/) and the files of the frontend.
 *
 * Inside ioBroker the web adapter authenticates every request before it reaches this app (its login, or its
 * default user when authentication is off). Only the token-protected endpoints of the `publicRouter` are
 * handed over in front of that login (see `publicRoutes()` in lib/web.js). Every JSON answer renders its
 * localized texts in the language of the request (see i18n/index.js).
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
import { registerWebComponentRoutes } from '../routes/webcomponents.js';
import { requireAdmin, requireOperateRight } from './access.js';
import { fail } from '../routes/respond.js';
import { demoCoverSvg } from '../spotify.js';
import { demoForecast, validCoords } from '../weather.js';

/** Largest JSON request body (settings, start page, kiosk reports). */
const JSON_BODY_LIMIT = '1mb';
/** Browser cache time of the frontend files; the files below are always revalidated (app updates). */
const STATIC_MAX_AGE = '1h';
const NO_CACHE = /(index\.html|sw\.js|manifest\.webmanifest)$/;

/**
 * @typedef {object} HttpOptions
 * @property {(msg: object) => void} broadcast sends a message to every browser (see live.js)
 * @property {string} publicDir folder of the built frontend (src-www/dist)
 * @property {(req: import('express').Request) => string} [wsToken] issues a one-time ticket for the WebSocket of
 *   the user of a request (see live.js)
 * @property {(req: import('express').Request) => string|undefined} [userOf] the ioBroker user whose rights
 *   apply to the writes of a request (without it, writes use the rights of web and everybody may change the
 *   settings)
 */

/**
 * Creates the express application.
 *
 * The routes without login live on a router of their own, exposed as `app.publicRouter`: inside ioBroker,
 * lib/web.js hands exactly these requests to it in front of the login of the web adapter, while everything
 * else keeps going through that login.
 *
 * @param {ReturnType<import('./context.js').createContext>} ctx
 * @param {HttpOptions} options
 * @returns {import('express').Express & {publicRouter: import('express').Router}}
 */
export function createApp(ctx, { broadcast, publicDir, wsToken, userOf }) {
  const { store, extensions } = ctx;
  const app = express();
  app.disable('x-powered-by');
  const localize = localizeResponses();
  app.use(localize);

  // (named publicRouter: express 4 apps have a throwing `router` getter)
  const publicRouter = createPublicRouter(ctx, localize);
  app.use(publicRouter);
  app.publicRouter = publicRouter;

  // other web sites and the sandboxed pages of external modules must not change anything
  app.use(blockForeignWrites);
  // changing the app (settings, start page, modules, discovery …) needs an ioBroker administrator
  const isAdmin = async (req) => (userOf ? ctx.iobroker.isAdministrator(userOf(req)) : true);
  app.use(requireAdmin(isAdmin));
  // operating the home needs the right to write states; without it a user may only look
  app.use(
    requireOperateRight(
      async (req) => (userOf ? ctx.iobroker.mayOperate(userOf(req)) : true),
      // in demo mode the visitors of a view-only instance may still play with the simulated installation
      () => ({ demo: ctx.store.isDemo, printer: ctx.printer.demo, spotify: ctx.spotify.demo }),
    ),
  );

  registerExtensionRoutes(app, { registry: extensions, onChange: () => store.extensionsChanged() });
  registerApiRoutes(app, {
    store,
    getSource: () => ctx.source,
    userOf,
    isAdmin,
    extensionManifests: () => extensions.manifests(),
    demo: ctx.demo,
    history: ctx.history,
    weather: ctx.weather,
    validCoords,
    demoForecast,
    // the discovery applies the integration profiles of this instance (built-in and own ones)
    discover: (objects, read, options) => discover(objects, read, { ...options, profiles: ctx.integrations.profiles }),
    integrations: ctx.integrations,
    controlIds,
    buildFixScript,
    cameraList: ctx.cameraList,
    alerts: ctx.alerts,
    motion: ctx.motion,
    printer: ctx.printer,
    spotify: ctx.spotify,
    surveillance: ctx.surveillance,
    frigate: ctx.frigate,
    kindPopupAllowed,
    statusPayload: ctx.statusPayload,
    broadcast,
    demoCoverSvg,
    kiosk: ctx.kiosk,
    waste: ctx.waste,
    ventilation: ctx.ventilation,
    allAlerts: ctx.allAlerts,
    pushover: ctx.pushover,
    wsToken,
  });
  registerWebComponentRoutes(app, { bridge: ctx.webComponents, userOf });
  // unknown API paths answer with JSON instead of the SPA fallback below
  app.use('/api', (_req, res) => fail(res, 404, 'api.notFound'));

  serveFrontend(app, publicDir);
  return app;
}

/**
 * The endpoints without login, each protected by a token of its own or harmless:
 *   GET  /api/health                       liveness check
 *   ALL  /api/webhook/<kind>/<camera>      motion events of Surveillance Station action rules
 *   …    /api/kiosk/…                      reports of the wall display agents (see kiosk.js)
 *
 * @param {ReturnType<import('./context.js').createContext>} ctx
 * @param {import('express').RequestHandler} localize the language middleware (lib/web.js calls the router
 *   directly, without the app's middleware)
 * @returns {import('express').Router}
 */
function createPublicRouter(ctx, localize) {
  const { store, motion, kiosk } = ctx;
  const router = express.Router();
  router.use(localize);
  // parses here so the public routes also get a body when called directly; a second parser skips parsed bodies
  router.use(express.json({ limit: JSON_BODY_LIMIT }));

  router.get('/api/health', (_req, res) => res.json({ ok: true }));

  // Surveillance Station action rules call this without credentials, protected by the webhook token.
  //   /api/webhook/motion/<camera>?token=..              normal motion detection
  //   /api/webhook/people/<camera>?token=..              advanced detection (people)
  //   /api/webhook/motion/<camera>?token=..&type=people  same as the line above
  // <camera> is the camera id (e.g. 21) or its name (e.g. Terrasse); an unknown numeric id is accepted.
  router.all('/api/webhook/:kind(motion|people)/:camera', (req, res) => {
    if (!safeEqual(String(req.query.token || ''), store.raw.webhookToken)) {
      return fail(res, 403, 'api.invalidToken');
    }
    const wanted = String(req.params.camera).trim().toLowerCase();
    const camera = ctx.cameraList().find((c) => c.id.toLowerCase() === wanted || c.name.toLowerCase() === wanted);
    if (!camera && !/^\d+$/.test(wanted)) {
      return fail(res, 404, 'cameras.unknownCamera');
    }
    const kind = req.params.kind === 'people' ? 'people' : normalizeKind(req.query.type);
    const fired = motion.trigger({ cameraId: camera ? camera.id : wanted, source: 'Webhook', kind });
    res.json({ ok: true, fired, kind });
  });

  // the Raspberry Pi agents of the wall displays report their sensors with the kiosk token (see kiosk-agent/)
  registerKioskReport(router, { hub: kiosk, getToken: () => store.raw.kioskToken, getSettings: () => store.effective.kiosk });
  return router;
}

/**
 * The built frontend: static files with an SPA fallback, so that reloading any view works.
 *
 * @param {import('express').Express} app the HomeApp express app
 * @param {string} publicDir folder of the built frontend (src-www/dist)
 */
function serveFrontend(app, publicDir) {
  if (!fs.existsSync(publicDir)) {
    return;
  }
  const setHeaders = (res, file) => NO_CACHE.test(file) && res.setHeader('Cache-Control', 'no-cache');
  app.use(express.static(publicDir, { maxAge: STATIC_MAX_AGE, setHeaders }));
  app.get('*', (_req, res) => res.sendFile(path.join(publicDir, 'index.html')));
}
