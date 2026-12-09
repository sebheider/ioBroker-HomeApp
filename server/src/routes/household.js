/**
 * Routes of the household helpers: waste collection calendar, ventilation advice and the Pushover push
 * notifications (status and test message).
 *
 *   GET  /api/waste           upcoming pickups, error, kinds of waste (WasteService#data + #kinds)
 *   POST /api/waste/refresh   downloads the calendar now and answers like GET /api/waste
 *   POST /api/waste/preview   checks a calendar address `{url}` before it is saved (previewWaste)
 *   GET  /api/ventilation     current ventilation advice (VentilationService#data)
 *   GET  /api/pushover        state of the push notifications
 *   POST /api/pushover/test   sends a test message with the values of the settings page
 *
 * Error texts and the localized texts inside the answers are rendered in the language of the request.
 */
import { translate } from '../i18n/index.js';
import { appLink, sanitizePushover } from '../pushover.js';
import { previewWaste } from '../waste.js';
import { httpError, jsonRoute } from './respond.js';

/** Title of the Pushover test message (the name of the app). */
const APP_NAME = 'HomeApp';

/**
 * @param {import('express').Express} app
 * @param {import('./index.js').ApiDeps} deps
 */
export function registerHouseholdRoutes(app, { store, waste, ventilation, pushover }) {
  /* ---------------------------------------------------------------- waste calendar */

  const wasteData = () => ({ ...(waste?.data() ?? { enabled: false, upcoming: [] }), kinds: waste?.kinds() ?? [] });

  app.get('/api/waste', (_req, res) => res.json(wasteData()));

  app.post(
    '/api/waste/refresh',
    jsonRoute(async () => {
      if (!waste?.cfg.url) throw httpError(409, 'waste.noCalendarAddress');
      await waste.refresh();
      return wasteData();
    }),
  );

  app.post(
    '/api/waste/preview',
    jsonRoute((req) => previewWaste(req.body?.url)),
  );

  /* ---------------------------------------------------------------- ventilation */

  app.get('/api/ventilation', (_req, res) => res.json(ventilation?.data() ?? { enabled: false, outdoor: null, rooms: [] }));

  /* ---------------------------------------------------------------- Pushover */

  app.get('/api/pushover', (_req, res) => res.json(pushover?.status() ?? { active: false, demo: false, lastSent: null, lastError: null }));

  // test message with the values of the settings page (empty keys = the stored ones), in the user's language
  app.post(
    '/api/pushover/test',
    jsonRoute(async (req) => {
      if (!pushover) throw httpError(404, 'pushover.notAvailable');
      const stored = store.raw.pushover ?? {};
      const body = req.body && typeof req.body === 'object' ? req.body : {};
      const cfg = sanitizePushover({ ...body, user: body.user || stored.user, token: body.token || stored.token });
      await pushover.send({ title: APP_NAME, message: translate(req.locale, 'pushover.testMessage'), url: appLink(cfg.appUrl) }, cfg);
      return { ok: true };
    }),
  );
}
