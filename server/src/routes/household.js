/**
 * Routes of the household helpers: waste collection calendar, ventilation advice and the Pushover push
 * notifications (status and test message).
 */
import { translate } from '../i18n/index.js';
import { appLink, sanitizePushover } from '../pushover.js';
import { previewWaste } from '../waste.js';
import { fail, jsonRoute, sendError } from './respond.js';

/**
 * @param {import('express').Express} app
 * @param {import('./index.js').ApiDeps} deps
 */
export function registerHouseholdRoutes(app, { store, waste, ventilation, pushover }) {
  /* ---------------------------------------------------------------- waste calendar */

  app.get('/api/waste', (_req, res) => res.json({ ...(waste?.data() ?? { enabled: false, upcoming: [] }), kinds: waste?.kinds() ?? [] }));

  app.post('/api/waste/refresh', async (_req, res) => {
    if (!waste?.cfg.url) return fail(res, 409, 'waste.noCalendarAddress');
    try {
      await waste.refresh();
      res.json({ ...waste.data(), kinds: waste.kinds() });
    } catch (err) {
      sendError(res, err);
    }
  });

  // checks a calendar address before it is saved
  app.post('/api/waste/preview', jsonRoute((req) => previewWaste(req.body?.url)));

  /* ---------------------------------------------------------------- ventilation */

  app.get('/api/ventilation', (_req, res) => res.json(ventilation?.data() ?? { enabled: false, outdoor: null, rooms: [] }));

  /* ---------------------------------------------------------------- Pushover */

  app.get('/api/pushover', (_req, res) => res.json(pushover?.status() ?? { active: false, demo: false, lastSent: null, lastError: null }));

  // test message with the values of the settings page (empty keys = the stored ones), in the user's language
  app.post('/api/pushover/test', async (req, res) => {
    if (!pushover) return fail(res, 404, 'pushover.notAvailable');
    const stored = store.raw.pushover ?? {};
    const body = req.body && typeof req.body === 'object' ? req.body : {};
    const cfg = sanitizePushover({ ...body, user: body.user || stored.user, token: body.token || stored.token });
    try {
      const message = translate(req.locale, 'pushover.testMessage');
      await pushover.send({ title: 'HomeApp', message, url: appLink(cfg.appUrl) }, cfg);
      res.json({ ok: true });
    } catch (err) {
      sendError(res, err);
    }
  });
}
