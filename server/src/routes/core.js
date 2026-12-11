/**
 * Core routes of the app (all behind the login of the web adapter, see routes/index.js):
 *
 *   GET  /api/ws-token              one-time ticket for the WebSocket handshake (see app/live.js)
 *   GET  /api/bootstrap             everything the app shows at start-up, plus who is logged in and whether
 *                                   that user may change the settings (`access`)
 *   GET  /api/status                connection status of the integrations
 *   GET  /api/config                configuration for the settings editor (secrets masked); the tokens of
 *                                   the webhook and the kiosk agents only for administrators
 *   PUT  /api/config                saves the settings (the integrations restart)
 *   PUT  /api/dashboard             saves the custom start page
 *   POST /api/state                 writes a datapoint `{id, value}` with the rights of the user
 *   POST /api/scenes/:id/run        runs the actions of a scene
 *   GET  /api/history               recorded series (`?ids=a,b&hours=24`)
 *   GET  /api/iobroker/search       datapoint search (`?q=…&limit=30`)
 *   POST /api/discovery             device suggestions from the ioBroker objects (`{scope}` limits them)
 *   GET  /api/discovery/scopes      object folders, rooms and functions a discovery can be limited to
 *   GET  /api/iobroker/permissions  which controlled datapoints the user may not write, plus a fix script
 *   GET  /api/alerts                current notifications
 *   POST /api/alerts/ack            acknowledges every notification
 *   POST /api/alerts/:id/ack        acknowledges one notification
 *   GET  /api/popup-preview         which kinds of detection may pop up right now
 *   GET  /api/kiosk                 the wall displays (kiosk agents)
 */
import { computedText, intlTag } from '../i18n/index.js';
import { isKioskId } from '../kiosk.js';
import { clamp } from '../util/number.js';
import { applyScope, discoveryScopes, normalizeScope } from '../discovery/scope.js';
import { fail, httpError, jsonRoute } from './respond.js';

/** Time range of `GET /api/history` in hours: default and limits (the history keeps 48 hours). */
const HISTORY_HOURS = { default: 24, min: 1, max: 48 };
/** Number of hits of `GET /api/iobroker/search`: default and limits. */
const SEARCH_LIMIT = { default: 30, min: 1, max: 100 };

/**
 * Registers the core routes.
 *
 * @param {import('express').Express} app
 * @param {import('./index.js').ApiDeps} deps
 */
export function registerCoreRoutes(app, deps) {
  registerStartupRoutes(app, deps);
  registerConfigRoutes(app, deps);
  registerStateRoutes(app, deps);
  registerIoBrokerRoutes(app, deps);
  registerAlertRoutes(app, deps);
}

/**
 * Every datapoint value the browser may show: the active source plus the local kiosk sensors.
 *
 * @param {import('./index.js').ApiDeps} deps the integrations of the routes
 * @param {import('./index.js').ApiDeps['getSource']} deps.getSource returns the active state source
 * @param {import('./index.js').ApiDeps['kiosk']} deps.kiosk wall display agents and their datapoints
 * @returns {Record<string, {val: unknown}>} state entries by datapoint id
 */
const stateSnapshot = ({ getSource, kiosk }) => ({
  ...Object.fromEntries(getSource().states),
  ...(kiosk ? Object.fromEntries(kiosk.states) : {}),
});

/**
 * Start-up data, status, WebSocket ticket and the list of the wall displays.
 *
 * @param {import('express').Express} app the express app
 * @param {import('./index.js').ApiDeps} deps the integrations of the routes
 */
function registerStartupRoutes(app, deps) {
  const {
    store,
    statusPayload,
    cameraList,
    motion,
    allAlerts,
    printer,
    spotify,
    waste,
    ventilation,
    kiosk,
    wsToken,
    extensionManifests,
    userOf,
    isAdmin,
  } = deps;

  if (wsToken) {
    app.get('/api/ws-token', (req, res) => res.json({ token: wsToken(req) }));
  }

  app.get('/api/bootstrap', async (req, res) => {
    const user = userOf(req);
    res.json({
      access: { user: user ? user.replace(/^system\.user\./, '') : null, admin: await isAdmin(req).catch(() => false) },
      config: store.publicConfig(),
      states: stateSnapshot(deps),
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

  app.get('/api/kiosk', (_req, res) => res.json({ agents: kiosk ? kiosk.list() : [] }));
}

/**
 * Settings editor and custom start page.
 *
 * @param {import('express').Express} app the express app
 * @param {import('./index.js').ApiDeps} deps the integrations of the routes
 * @param {import('./index.js').ApiDeps['store']} deps.store configuration store
 * @param {import('./index.js').ApiDeps['isAdmin']} deps.isAdmin whether the user of a request may change the app
 */
function registerConfigRoutes(app, { store, isAdmin }) {
  app.get('/api/config', async (req, res) => {
    // the tokens open the webhook and the kiosk endpoints without login – only for whoever may change them
    const admin = await isAdmin(req).catch(() => false);
    res.json({
      config: store.editableConfig(),
      ...(admin ? { webhookToken: store.raw.webhookToken, kioskToken: store.raw.kioskToken } : {}),
    });
  });

  app.put(
    '/api/config',
    jsonRoute((req) => {
      store.update(req.body);
      return { ok: true };
    }, 400),
  );

  app.put('/api/dashboard', (req, res) => {
    if (!req.body || typeof req.body !== 'object' || !Array.isArray(req.body.widgets)) {
      return fail(res, 400, 'api.invalidDashboard');
    }
    res.json({ ok: true, dashboard: store.setDashboard(req.body) });
  });
}

/**
 * Writing datapoints, scenes and the recorded history. Writes run with the rights of the user of the request.
 *
 * @param {import('express').Express} app the express app
 * @param {import('./index.js').ApiDeps} deps the integrations of the routes
 * @param {import('./index.js').ApiDeps['store']} deps.store configuration store
 * @param {import('./index.js').ApiDeps['getSource']} deps.getSource returns the active state source
 * @param {import('./index.js').ApiDeps['userOf']} deps.userOf ioBroker user id whose rights apply to a write
 * @param {import('./index.js').ApiDeps['demo']} deps.demo simulated state source (its history in demo mode)
 * @param {import('./index.js').ApiDeps['history']} deps.history recorded time series
 * @param {import('./index.js').ApiDeps['kiosk']} deps.kiosk wall display agents and their datapoints
 */
function registerStateRoutes(app, { store, getSource, userOf, demo, history, kiosk }) {
  /**
   * Configured ids and the local kiosk datapoints.
   *
   * @param {string} id datapoint id
   * @returns {boolean}
   */
  const knownId = (id) => store.stateIds().has(id) || Boolean(kiosk?.states.has(id));

  app.post(
    '/api/state',
    jsonRoute(async (req) => {
      const { id, value } = req.body || {};
      if (typeof id !== 'string' || !store.stateIds().has(id)) {
        throw httpError(400, 'api.unknownDatapoint');
      }
      if (isKioskId(id)) {
        throw httpError(400, 'api.kioskSensorsReadOnly');
      }
      await getSource().set(id, value, { user: userOf(req) });
      return { ok: true };
    }),
  );

  app.post('/api/scenes/:id/run', async (req, res) => {
    const scene = store.effective.scenes.find((s) => s.id === req.params.id);
    if (!scene) {
      return fail(res, 404, 'api.sceneNotFound');
    }
    const user = userOf(req);
    // async wrapper: an action that throws synchronously counts as failed instead of failing the request
    const results = await Promise.allSettled((scene.actions || []).map(async (a) => getSource().set(a.state, a.value, { user })));
    const failed = results.filter((r) => r.status === 'rejected').length;
    res.json({ ok: failed === 0, failed });
  });

  app.get('/api/history', (req, res) => {
    const ids = String(req.query.ids || '')
      .split(',')
      .filter((id) => id && knownId(id));
    const hours = clamp(Number(req.query.hours) || HISTORY_HOURS.default, HISTORY_HOURS.min, HISTORY_HOURS.max);
    // the demo source simulates its history; the kiosk sensors are real even in demo mode and recorded
    const simulated = store.isDemo ? ids.filter((id) => !isKioskId(id)) : [];
    const recorded = store.isDemo ? ids.filter(isKioskId) : ids;
    res.json({ ...Object.fromEntries(simulated.map((id) => [id, demo.history(id, hours)])), ...history.query(recorded, hours) });
  });
}

/**
 * Datapoint search, device discovery and the write-permission check.
 *
 * @param {import('express').Express} app the express app
 * @param {import('./index.js').ApiDeps} deps the integrations of the routes
 * @param {import('./index.js').ApiDeps['store']} deps.store configuration store
 * @param {import('./index.js').ApiDeps['getSource']} deps.getSource returns the active state source
 * @param {import('./index.js').ApiDeps['userOf']} deps.userOf ioBroker user id whose rights apply to a write
 * @param {import('./index.js').ApiDeps['kiosk']} deps.kiosk wall display agents and their datapoints
 * @param {import('./index.js').ApiDeps['discover']} deps.discover device discovery over the ioBroker objects
 * @param {import('./index.js').ApiDeps['controlIds']} deps.controlIds state ids the app writes to
 * @param {import('./index.js').ApiDeps['buildFixScript']} deps.buildFixScript script that grants write access
 */
function registerIoBrokerRoutes(app, { store, getSource, userOf, kiosk, discover, controlIds, buildFixScript }) {
  app.get('/api/iobroker/search', (req, res) => {
    const max = clamp(Math.floor(Number(req.query.limit)) || SEARCH_LIMIT.default, SEARCH_LIMIT.min, SEARCH_LIMIT.max);
    // the local kiosk datapoints first, the source fills the rest
    const local = kiosk ? kiosk.search(req.query.q, max) : [];
    res.json(local.length >= max ? local.slice(0, max) : [...local, ...getSource().search(req.query.q, max - local.length)]);
  });

  /** The full objects (with channels, devices and enums) of a connected ioBroker, freshly loaded. */
  const discoveryObjects = async () => {
    const source = getSource();
    if (store.isDemo || !source.connected) {
      throw httpError(409, 'api.discoveryNotInDemo');
    }
    await source.refreshObjects?.();
    await source.discoveryReady;
    return { source, objects: source.discoveryObjects?.size ? source.discoveryObjects : source.objects };
  };

  app.post(
    '/api/discovery',
    jsonRoute(async (req) => {
      const { source, objects } = await discoveryObjects();
      // `scope` limits the proposal to object folders, rooms and functions (see discovery/scope.js)
      return applyScope(await discover(objects, (id) => source.read(id)), objects, normalizeScope(req.body?.scope));
    }, 500),
  );

  app.get(
    '/api/discovery/scopes',
    jsonRoute(async (req) => discoveryScopes((await discoveryObjects()).objects, req.locale), 500),
  );

  app.get(
    '/api/iobroker/permissions',
    jsonRoute(async (req) => {
      const source = getSource();
      if (store.isDemo) {
        throw httpError(409, 'api.notInDemo');
      }
      if (!source.connected) {
        throw httpError(409, 'iobroker.notAvailable');
      }
      const ids = controlIds(store.effective);
      const check = await source.checkWriteAccess(ids, userOf(req));
      const blocked = check.items.filter((item) => item.found && !item.writable);
      return {
        user: check.userId,
        groups: check.groups,
        groupsAllowWrite: check.groupsAllowWrite,
        total: ids.length,
        missing: check.items.filter((item) => !item.found).map((item) => item.id),
        blocked: blocked.map(({ id, owner, ownerGroup, state }) => ({ id, owner, ownerGroup, state })),
        script: blocked.length ? buildFixScript(blocked.map((item) => item.id)) : '',
      };
    }, 500),
  );
}

/**
 * Notifications and the preview of the pop-up schedule rules.
 *
 * @param {import('express').Express} app the express app
 * @param {import('./index.js').ApiDeps} deps the integrations of the routes
 * @param {import('./index.js').ApiDeps['store']} deps.store configuration store
 * @param {import('./index.js').ApiDeps['alerts']} deps.alerts user-defined notifications
 * @param {import('./index.js').ApiDeps['allAlerts']} deps.allAlerts all current notifications
 * @param {import('./index.js').ApiDeps['cameraList']} deps.cameraList cameras as shown in the app
 * @param {import('./index.js').ApiDeps['kindPopupAllowed']} deps.kindPopupAllowed whether a detection may pop up
 */
function registerAlertRoutes(app, { store, alerts, allAlerts, cameraList, kindPopupAllowed }) {
  app.get('/api/alerts', (_req, res) => res.json(allAlerts()));
  app.post('/api/alerts/ack', (_req, res) => res.json({ ok: true, acknowledged: alerts.ackAll() }));
  app.post('/api/alerts/:id/ack', (req, res) => {
    if (!alerts.ack(req.params.id)) {
      return fail(res, 404, 'api.alertNotFound');
    }
    res.json({ ok: true });
  });

  // which kinds of detection may pop up right now according to the saved schedule rules
  app.get('/api/popup-preview', (_req, res) => {
    const cfg = store.effective;
    const now = new Date();
    const cameras = cameraList();
    // with cameras: allowed on at least one of them; without: the rules that name no camera decide
    const allowedSomewhere = (kind) =>
      cameras.length ? cameras.some((c) => kindPopupAllowed(cfg.app, kind, c.id, now)) : kindPopupAllowed(cfg.app, kind, '', now);
    res.json({
      // server time, in the clock format of the requesting browser's language
      now: computedText((locale) => now.toLocaleTimeString(intlTag(locale), { hour: '2-digit', minute: '2-digit' })),
      rules: (cfg.app.popupRules || []).filter((r) => r.enabled !== false).length,
      motion: allowedSomewhere('motion'),
      people: allowedSomewhere('people'),
    });
  });
}
