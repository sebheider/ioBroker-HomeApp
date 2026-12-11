/**
 * The running app: assembles the integrations (context.js), the live push (live.js), the event wiring
 * (events.js, notifications.js), the HTTP application (http.js) and the configuration life cycle
 * (apply-config.js) into one object with `start()` and `stop()`.
 *
 * Both hosts of the app use it:
 *   - lib/web.js, the ioBroker web extension: mounts `app` on web's router, starts the live push on web's
 *     HTTP server and forwards web's state changes to `ctx.iobroker`;
 *   - scripts/dev-server.mjs: the same on a plain HTTP server, in demo mode.
 *
 * Life cycle: {@link createHomeApp} builds everything without connecting anything; `start()` begins the
 * history recording, serves the WebSocket and applies the configuration – and applies it again whenever the
 * settings are saved; `stop()` undoes all of that.
 *
 * Timers: while the app runs inside ioBroker, the timers of all modules run through the adapter object
 * (registered with util/timers.js on `start()`, released on `stop()`), so the adapter cancels whatever is
 * left over when it is unloaded – a rule of the ioBroker repository. Without an adapter (development server)
 * the global timers are used.
 */
import { useAdapterTimers } from '../util/timers.js';
import { applyConfig } from './apply-config.js';
import { createContext, stopIntegrations } from './context.js';
import { DemoKiosk } from './demo-kiosk.js';
import { wireEvents } from './events.js';
import { createApp } from './http.js';
import { attachLivePush, createLivePush, createWebSocketTickets } from './live.js';
import { createAlertFanout } from './notifications.js';

/**
 * @typedef {object} HomeApp
 * @property {ReturnType<typeof createContext>} ctx the integrations and their shared state
 * @property {ReturnType<typeof createApp>} app the express application (to be mounted at the base path)
 * @property {import('express').Router} publicRouter the endpoints without login (see http.js)
 * @property {(server: import('node:http').Server, wsPath: string) => void} start starts the app and serves the
 *   live push WebSocket at `wsPath` of `server`
 * @property {() => void} stop stops everything `start()` began, persists the history and closes the
 *   WebSocket connections
 */

/**
 * Builds the app; nothing connects before `start()`.
 *
 * @param {object} options
 * @param {ioBroker.Adapter|null} [options.adapter] the adapter object web gave the extension (none: no ioBroker)
 * @param {string} [options.systemLanguage] the ioBroker system language (see createContext)
 * @param {string} [options.moduleDir] folder of the installed external modules (see createContext)
 * @param {string} options.publicDir folder of the built frontend
 * @param {(req: import('express').Request) => string|undefined} [options.userOf] the ioBroker user whose
 *   rights apply to the writes of a request (none: the rights of web)
 * @returns {HomeApp}
 */
export function createHomeApp({ adapter, systemLanguage, moduleDir, publicDir, userOf }) {
  const ctx = createContext({ adapter, systemLanguage, moduleDir });
  const live = createLivePush();
  const tickets = createWebSocketTickets();
  const demoKiosk = new DemoKiosk(ctx);
  const alertFanout = createAlertFanout(ctx, live.broadcast);
  const deps = { live, alertFanout, demoKiosk };
  wireEvents(ctx, deps);
  // the ticket carries the user of the request: the web components' subscriptions are checked against it
  const app = createApp(ctx, { broadcast: live.broadcast, publicDir, wsToken: (req) => tickets.issue(userOf?.(req)), userOf });

  let running = false;
  let detachLivePush = null;
  /** Whether the timers run through the adapter object (web's adapter offers the adapter timer functions). */
  const adapterTimers = typeof adapter?.setTimeout === 'function';
  const reapply = () => running && applyConfig(ctx, deps);
  const pushDashboard = (dashboard) => live.broadcast({ t: 'dashboard', dashboard });

  return {
    ctx,
    app,
    publicRouter: app.publicRouter,

    start(server, wsPath) {
      if (running) {
        return;
      }
      running = true;
      // before anything schedules a timer: from now on the adapter cancels the timers when it is unloaded
      if (adapterTimers) {
        useAdapterTimers(adapter);
      }
      ctx.history.start(function* () {
        yield* ctx.source.states.entries();
        yield* ctx.kiosk.states.entries();
      });
      // the WebSocket upgrade does not pass web's login: the browser brings a ticket from /api/ws-token
      detachLivePush = attachLivePush(server, live, {
        authorized: (req) => {
          const ticket = tickets.consume(req.url);
          if (ticket) {
            req.homeappUser = ticket.user;
          }
          return Boolean(ticket);
        },
        onConnection: (ws, req) => ctx.webComponents.connect(ws, req.homeappUser),
        onMessage: (ws, msg) => ctx.webComponents.message(ws, msg),
        onClose: (ws) => ctx.webComponents.disconnect(ws),
        statusPayload: ctx.statusPayload,
        onRadarWatch: () => ctx.kiosk.watchRadar(live.radarWatched()),
        path: wsPath,
      });
      ctx.store.on('change', reapply);
      ctx.store.on('dashboard', pushDashboard);
      reapply();
    },

    stop() {
      running = false;
      detachLivePush?.();
      detachLivePush = null;
      ctx.store.off('change', reapply);
      ctx.store.off('dashboard', pushDashboard);
      stopIntegrations(ctx);
      demoKiosk.stop();
      tickets.clear();
      // the timers cancelled above were cleared through the adapter that created them; new ones use the globals
      if (adapterTimers) {
        useAdapterTimers(null);
      }
    },
  };
}
