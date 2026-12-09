/**
 * Core routes of the app: start-up data, configuration, start page, datapoints, scenes, history, search,
 * discovery, write permissions, notifications and the status of the integrations.
 */
import { computedText, intlTag } from '../i18n/index.js';
import { isKioskId } from '../kiosk.js';
import { fail, sendError } from './respond.js';

/**
 * @param {import('express').Express} app
 * @param {import('./index.js').ApiDeps} deps
 */
export function registerCoreRoutes(app, deps) {
  const { store, getSource, demo, history, discover, controlIds, buildFixScript, alerts, motion, printer, spotify, statusPayload, cameraList, kindPopupAllowed } = deps;
  const { kiosk, waste, ventilation, wsToken, userOf, extensionManifests, allAlerts } = deps;

  /** Every datapoint value the browser may show: the active source plus the local kiosk sensors. */
  const stateSnapshot = () => ({ ...Object.fromEntries(getSource().states), ...(kiosk ? Object.fromEntries(kiosk.states) : {}) });
  /** Configured ids and the local kiosk datapoints. */
  const knownId = (id) => store.stateIds().has(id) || Boolean(kiosk?.states.has(id));

  if (wsToken) app.get('/api/ws-token', (_req, res) => res.json({ token: wsToken() }));

  app.get('/api/bootstrap', (_req, res) => {
    res.json({
      config: store.publicConfig(),
      states: stateSnapshot(),
      status: statusPayload(),
      cameras: cameraList(),
      recentMotion: motion.recent,
      alerts: allAlerts(),
      printer: printer.data,
      spotify: spotify.current(),
      waste: waste?.data() ?? null,
      ventilation: ventilation?.data() ?? null,
      extensions: extensionManifests(),
    });
  });

  app.get('/api/status', (_req, res) => res.json(statusPayload()));

  /* ---------------------------------------------------------------- configuration */

  app.get('/api/config', (_req, res) => {
    res.json({ config: store.editableConfig(), webhookToken: store.raw.webhookToken, kioskToken: store.raw.kioskToken });
  });

  app.put('/api/config', (req, res) => {
    try {
      store.update(req.body);
      res.json({ ok: true });
    } catch (err) {
      sendError(res, err, 400);
    }
  });

  app.put('/api/dashboard', (req, res) => {
    if (!req.body || typeof req.body !== 'object' || !Array.isArray(req.body.widgets)) return fail(res, 400, 'api.invalidDashboard');
    res.json({ ok: true, dashboard: store.setDashboard(req.body) });
  });

  /* ---------------------------------------------------------------- datapoints and scenes */

  // writes happen with the rights of the user logged in at the web adapter (see iobroker.js)
  app.post('/api/state', async (req, res) => {
    const { id, value } = req.body || {};
    if (typeof id !== 'string' || !store.stateIds().has(id)) return fail(res, 400, 'api.unknownDatapoint');
    if (isKioskId(id)) return fail(res, 400, 'api.kioskSensorsReadOnly');
    try {
      await getSource().set(id, value, { user: userOf(req) });
      res.json({ ok: true });
    } catch (err) {
      sendError(res, err);
    }
  });

  app.post('/api/scenes/:id/run', async (req, res) => {
    const scene = store.effective.scenes.find((s) => s.id === req.params.id);
    if (!scene) return fail(res, 404, 'api.sceneNotFound');
    const user = userOf(req);
    // async wrapper: an action that throws synchronously counts as failed instead of failing the request
    const results = await Promise.allSettled((scene.actions || []).map(async (a) => getSource().set(a.state, a.value, { user })));
    const failed = results.filter((r) => r.status === 'rejected').length;
    res.json({ ok: failed === 0, failed });
  });

  app.get('/api/history', (req, res) => {
    const ids = String(req.query.ids || '').split(',').filter((id) => id && knownId(id));
    const hours = Math.min(48, Math.max(1, Number(req.query.hours) || 24));
    // the kiosk sensors are real even in demo mode, so their recorded history is used
    const recorded = store.isDemo ? ids.filter(isKioskId) : ids;
    const simulated = store.isDemo ? ids.filter((id) => !isKioskId(id)) : [];
    res.json({ ...Object.fromEntries(simulated.map((id) => [id, demo.history(id, hours)])), ...history.query(recorded, hours) });
  });

  /* ---------------------------------------------------------------- ioBroker objects */

  app.get('/api/iobroker/search', (req, res) => {
    const max = Math.max(1, Math.min(100, Math.floor(Number(req.query.limit)) || 30));
    // the local kiosk datapoints first, the source fills the rest
    const local = kiosk ? kiosk.search(req.query.q, max) : [];
    res.json(local.length >= max ? local.slice(0, max) : [...local, ...getSource().search(req.query.q, max - local.length)]);
  });

  app.post('/api/discovery', async (_req, res) => {
    const source = getSource();
    if (store.isDemo || !source.connected) return fail(res, 409, 'api.discoveryNotInDemo');
    try {
      await source.refreshObjects?.();
      await source.discoveryReady;
      res.json(await discover(source.discoveryObjects?.size ? source.discoveryObjects : source.objects, (id) => source.read(id)));
    } catch (err) {
      sendError(res, err, 500);
    }
  });

  // which controlled datapoints the logged-in user may not write, plus a script that fixes the object rights
  app.get('/api/iobroker/permissions', async (req, res) => {
    const source = getSource();
    if (store.isDemo) return fail(res, 409, 'api.notInDemo');
    if (!source.connected) return fail(res, 409, 'iobroker.notAvailable');
    try {
      const ids = controlIds(store.effective);
      const check = await source.checkWriteAccess(ids, userOf(req));
      const blocked = check.items.filter((i) => i.found && !i.writable);
      res.json({
        user: check.userId,
        groups: check.groups,
        groupsAllowWrite: check.groupsAllowWrite,
        total: ids.length,
        missing: check.items.filter((i) => !i.found).map((i) => i.id),
        blocked: blocked.map(({ id, owner, ownerGroup, state }) => ({ id, owner, ownerGroup, state })),
        script: blocked.length ? buildFixScript(blocked.map((b) => b.id)) : '',
      });
    } catch (err) {
      sendError(res, err, 500);
    }
  });

  /* ---------------------------------------------------------------- notifications */

  app.get('/api/alerts', (_req, res) => res.json(allAlerts()));
  app.post('/api/alerts/ack', (_req, res) => res.json({ ok: true, acknowledged: alerts.ackAll() }));
  app.post('/api/alerts/:id/ack', (req, res) => {
    if (!alerts.ack(req.params.id)) return fail(res, 404, 'api.alertNotFound');
    res.json({ ok: true });
  });

  // which kinds of detection may pop up right now according to the saved schedule rules
  app.get('/api/popup-preview', (_req, res) => {
    const cfg = store.effective;
    const now = new Date();
    const allowed = (kind, id) => kindPopupAllowed(cfg.app, kind, id, now);
    const cams = cameraList();
    res.json({
      // server time, in the clock format of the requesting browser's language
      now: computedText((locale) => now.toLocaleTimeString(intlTag(locale), { hour: '2-digit', minute: '2-digit' })),
      rules: (cfg.app.popupRules || []).filter((r) => r.enabled !== false).length,
      motion: cams.length ? cams.some((c) => allowed('motion', c.id)) : allowed('motion', ''),
      people: cams.length ? cams.some((c) => allowed('people', c.id)) : allowed('people', ''),
    });
  });

  /* ---------------------------------------------------------------- wall displays */

  app.get('/api/kiosk', (_req, res) => res.json({ agents: kiosk ? kiosk.list() : [] }));
}
