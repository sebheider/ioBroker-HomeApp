'use strict';

/**
 * ioBroker web extension entry: runs HomeApp inside the web adapter.
 *
 * The web adapter creates one instance of this class per HomeApp instance (see io-package.json
 * `common.webExtension`) and hands it its HTTP server, an adapter object of its own and an express router of
 * its own. The extension then
 *   - mounts the HomeApp express app (server/src/app/http.js) below `/<adapter name>` (e.g. /homeapp),
 *   - attaches the live push WebSocket at `/<adapter name>/ws` to web's HTTP server,
 *   - names the endpoints that protect themselves with a token (camera webhook, kiosk agents, health) in
 *     publicRoutes(), so they are reachable in front of web's login,
 *   - reads, subscribes and writes the ioBroker states directly through the adapter object
 *     (server/src/iobroker.js); web forwards every state change to {@link HomeAppWebExtension#stateChange}.
 *     Writes run with the rights of the user logged in at web (see {@link HomeAppWebExtension#userOf}).
 *
 * The server modules are ES modules; this file is CommonJS (web loads extensions with require), so it loads
 * them with dynamic import(). The data directory reaches them through a global symbol that
 * server/src/config/paths.js reads when it is imported.
 *
 * Life cycle: constructor -> start() (async, awaited by web through waitForReady) ... unload() (on stop or
 * hot reload; web waits at most 5 s for it). Requires web 9.5.0+: since then the subscriptions made through
 * the adapter object belong to the extension and are released by web when it stops.
 */

const fs = require('node:fs');
const path = require('node:path');
const { getAbsoluteInstanceDataDir } = require('@iobroker/adapter-core');

/** Former adapter name; its instance data is taken over once (see adoptLegacyData). */
const LEGACY_ADAPTER_NAME = 'homeapp-gui';
/** Global symbol of the data directory (read by server/src/config/paths.js). */
const DATA_DIR_SYMBOL = Symbol.for('homeapp.dataDir');

class HomeAppWebExtension {
  /**
   * @param {import('node:http').Server} server HTTP(S) server of the web adapter
   * @param {{secure: boolean, port: number|string, language?: string, defaultUser?: string, auth?: boolean}} webSettings
   *   settings of the web instance
   * @param {ioBroker.Adapter} adapter the adapter object web gave this extension (logging, states, objects)
   * @param {ioBroker.InstanceObject} instanceSettings the instance object of this adapter (`system.adapter.homeapp.0`)
   * @param {import('express').Router} app the router web reserved for this extension; paths are not stripped
   */
  constructor(server, webSettings, adapter, instanceSettings, app) {
    this.server = server;
    this.webSettings = webSettings || {};
    this.adapter = adapter;
    this.app = app;
    this.namespace = instanceSettings._id.substring('system.adapter.'.length);
    this.adapterName = this.namespace.split('.')[0];
    /** URL prefix of the app, with trailing slash (the frontend is built with the same base, see BASE_URL). */
    this.basePath = `/${this.adapterName}/`;
    this.dataDir = getAbsoluteInstanceDataDir(this.namespace);
    this.publicDir = path.resolve(__dirname, '..', 'client', 'dist');
    this.stopped = false;
    /** The integrations of the server (set by start()). */
    this.ctx = null;
    /** Router of the endpoints without login (set by start(), see publicRoutes). */
    this.publicRouter = null;
    this.supportsHotReload = true;
    this.ready = this.start();
  }

  /** Called by web: `onReady` once the start finished (also after a failed start, which is logged). */
  waitForReady(onReady) {
    this.ready.then(onReady, (err) => {
      this.adapter.log.error(`HomeApp could not be started: ${err.stack || err}`);
      onReady();
    });
  }

  /** Tile on web's welcome page. */
  welcomePage() {
    return {
      link: `${this.adapterName}/`,
      name: 'ioBroker HomeApp',
      img: `adapter/${this.adapterName}/${this.adapterName}.png`,
      color: '#7658ff',
      order: 20,
      pro: false,
    };
  }

  /**
   * Called by web for every state change it receives (also of ids that others subscribed); the ioBroker
   * source keeps only the ones the configuration needs.
   * @param {string} id
   * @param {ioBroker.State|null|undefined} state
   */
  stateChange(id, state) {
    if (!this.stopped) this.ctx?.iobroker.onStateChange(id, state);
  }

  /**
   * ioBroker user whose rights apply to the writes of a request: the user logged in at web (`req.user` is
   * the user name, set by web's session, basic authentication or IP whitelist), else web's default user,
   * which web also uses for its own clients while authentication is off.
   * @param {import('express').Request} req
   * @returns {string} e.g. `system.user.admin`
   */
  userOf(req) {
    const name = typeof req.user === 'string' && req.user ? req.user : this.webSettings.defaultUser || 'admin';
    return name.startsWith('system.user.') ? name : `system.user.${name}`;
  }

  /**
   * Paths web hands to this extension in front of its login. They get the raw request (full URL, no body,
   * no session), so the URL is shortened to the app's own path and only the public router answers it:
   * the token-protected webhook and kiosk agent endpoints and the health check. Anything the public router
   * does not answer (e.g. GET /api/kiosk, the list of the wall displays) goes back to web via next() and
   * then needs the usual login.
   */
  publicRoutes() {
    const prefix = this.basePath.slice(0, -1);
    const forwardToPublicRouter = (req, res, next) => {
      const router = this.publicRouter;
      // not started yet (or failed): web's normal chain answers, with login
      if (!router || this.stopped) return next();
      const originalUrl = req.url;
      if (req.url.startsWith(prefix)) req.url = req.url.slice(prefix.length) || '/';
      router(req, res, (err) => {
        req.url = originalUrl;
        next(err);
      });
    };
    return [
      { path: `${this.basePath}api/webhook`, handler: forwardToPublicRouter },
      { path: `${this.basePath}api/kiosk`, handler: forwardToPublicRouter },
      { path: `${this.basePath}api/health`, handler: forwardToPublicRouter },
    ];
  }

  /** Loads the server modules, builds the integrations and mounts the app. */
  async start() {
    if (!fs.existsSync(path.join(this.publicDir, 'index.html'))) {
      throw new Error('Frontend not built: client/dist/index.html is missing');
    }
    this.adoptLegacyData();
    const systemLanguage = await this.readSystemLanguage();
    // read by server/src/config/paths.js when the server modules are imported below
    globalThis[DATA_DIR_SYMBOL] = this.dataDir;

    const [{ createContext, stopIntegrations }, { applyConfig }, { DemoKiosk }, { wireEvents }, { createLivePush, createWebSocketTickets, attachLivePush }, { createApp }, { createAlertFanout }] =
      await Promise.all([
        import('../server/src/app/context.js'),
        import('../server/src/app/apply-config.js'),
        import('../server/src/app/demo-kiosk.js'),
        import('../server/src/app/events.js'),
        import('../server/src/app/live.js'),
        import('../server/src/app/http.js'),
        import('../server/src/app/notifications.js'),
      ]);

    // unloaded while the modules were loading
    if (this.stopped) return;
    this.stopIntegrations = stopIntegrations;
    const ctx = createContext({ adapter: this.adapter, systemLanguage, moduleDir: path.join(this.dataDir, 'modules') });
    this.ctx = ctx;
    this.live = createLivePush();
    this.webSocketTickets = createWebSocketTickets();
    this.demoKiosk = new DemoKiosk(ctx);
    this.alertFanout = createAlertFanout(ctx, this.live.broadcast);
    wireEvents(ctx, { live: this.live, alertFanout: this.alertFanout, demoKiosk: this.demoKiosk });
    ctx.history.start(function* () {
      yield* ctx.source.states.entries();
      yield* ctx.kiosk.states.entries();
    });

    const app = createApp(ctx, {
      broadcast: this.live.broadcast,
      publicDir: this.publicDir,
      wsToken: () => this.webSocketTickets.issue(),
      userOf: (req) => this.userOf(req),
    });
    // Web does not strip the extension's prefix, and the frontend calls /<adapter name>/api/..., so the app
    // is mounted below it. (At the root, its SPA fallback would also answer every other path of web.)
    this.app.use(this.basePath.slice(0, -1), app);
    this.publicRouter = app.publicRouter;
    // the WebSocket upgrade does not pass web's login: the browser brings a one-time ticket from /api/ws-token
    this.detachLivePush = attachLivePush(this.server, this.live, {
      authorized: (req) => this.webSocketTickets.consume(req.url),
      statusPayload: ctx.statusPayload,
      onRadarWatch: () => ctx.kiosk.watchRadar(this.live.radarWatched()),
      path: `${this.basePath}ws`,
    });

    this.applyConfig = () => {
      if (!this.stopped) applyConfig(ctx, { live: this.live, alertFanout: this.alertFanout, demoKiosk: this.demoKiosk });
    };
    this.onDashboard = (dashboard) => this.live.broadcast({ t: 'dashboard', dashboard });
    ctx.store.on('change', this.applyConfig);
    ctx.store.on('dashboard', this.onDashboard);
    this.applyConfig();
    await this.adapter.setForeignStateAsync(`${this.namespace}.info.extension`, true, true);
    this.adapter.log.info(`ioBroker HomeApp is served at ${this.basePath}`);
  }

  /**
   * The ioBroker system language (`system.config` -> `common.language`, e.g. "de" or "en"), else the language
   * setting of web; empty if neither is known. HomeApp uses it for texts without a browser (push
   * notifications) while its own language setting is "automatic".
   * @returns {Promise<string>}
   */
  async readSystemLanguage() {
    try {
      const config = await this.adapter.getForeignObjectAsync('system.config');
      if (typeof config?.common?.language === 'string' && config.common.language) return config.common.language;
    } catch (err) {
      this.adapter.log.debug(`HomeApp: system language not available: ${err.message}`);
    }
    return typeof this.webSettings.language === 'string' ? this.webSettings.language : '';
  }

  /**
   * The adapter was called `homeapp-gui` before. A new instance without data of its own starts with a copy of
   * the data folder of the old instance with the same number (iobroker-data/homeapp-gui.<n>); the old folder
   * stays untouched, so the old adapter keeps working until it is removed.
   */
  adoptLegacyData() {
    const instance = this.namespace.split('.')[1];
    const legacyDir = path.join(path.dirname(this.dataDir), `${LEGACY_ADAPTER_NAME}.${instance}`);
    if (this.adapterName === LEGACY_ADAPTER_NAME || !fs.existsSync(legacyDir)) return;
    if (fs.existsSync(this.dataDir) && fs.readdirSync(this.dataDir).length > 0) return;
    try {
      fs.cpSync(legacyDir, this.dataDir, { recursive: true });
      this.adapter.log.info(`HomeApp: data taken over from ${legacyDir} to ${this.dataDir}`);
    } catch (err) {
      this.adapter.log.warn(`HomeApp: data of ${legacyDir} could not be taken over: ${err.message}`);
    }
  }

  /** Stops everything start() set up; the router and the subscriptions web gave us are released by web itself. */
  async unload() {
    this.stopped = true;
    this.publicRouter = null;
    this.detachLivePush?.();
    if (this.ctx) {
      this.ctx.store.off('change', this.applyConfig);
      this.ctx.store.off('dashboard', this.onDashboard);
      this.stopIntegrations(this.ctx);
      this.demoKiosk.stop();
    }
    this.webSocketTickets?.clear();
    // a start still in progress could otherwise set info.extension to true after the false below
    await this.ready.catch(() => {});
    try {
      await this.adapter.setForeignStateAsync(`${this.namespace}.info.extension`, false, true);
    } catch (err) {
      this.adapter.log.warn(`HomeApp state could not be updated: ${err.message}`);
    }
    // only if no newer instance (hot reload) took it over in the meantime
    if (globalThis[DATA_DIR_SYMBOL] === this.dataDir) delete globalThis[DATA_DIR_SYMBOL];
  }
}

module.exports = HomeAppWebExtension;
