/**
 * Development server: runs the HomeApp server outside of ioBroker, in demo mode (simulated installation).
 *
 * Inside ioBroker, the app runs as an extension of the web adapter (lib/web.js) and talks to ioBroker
 * through web's adapter object. For working on the frontend without an ioBroker installation this script
 * mounts the same express app below /homeapp on a plain HTTP server, attaches the live push WebSocket and
 * always shows the sample installation. It is not part of the adapter package.
 *
 * Usage:
 *   node scripts/dev-server.mjs [--port 8099] [--data ./data]
 *   npm --prefix client run dev     # Vite on :5173 proxies /homeapp/api and /homeapp/ws to this server
 */
import http from 'node:http';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { fileURLToPath } from 'node:url';
import express from 'express';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
/** Mount point of the app, the same as inside the web adapter. */
const BASE_PATH = '/homeapp';

const { values: args } = parseArgs({
  options: {
    port: { type: 'string', default: '8099' },
    data: { type: 'string', default: path.join(ROOT, 'data') },
  },
});

// read by server/src/config/paths.js when the server modules are imported
globalThis[Symbol.for('homeapp.dataDir')] = path.resolve(args.data);

const { createContext, stopIntegrations } = await import('../server/src/app/context.js');
const { applyConfig } = await import('../server/src/app/apply-config.js');
const { DemoKiosk } = await import('../server/src/app/demo-kiosk.js');
const { wireEvents } = await import('../server/src/app/events.js');
const { attachLivePush, createLivePush, createWebSocketTickets } = await import('../server/src/app/live.js');
const { createApp } = await import('../server/src/app/http.js');
const { createAlertFanout } = await import('../server/src/app/notifications.js');

const ctx = createContext();
// without ioBroker only the sample installation has data
if (!ctx.store.isDemo) ctx.store.commit({ ...ctx.store.raw, demo: true });

const live = createLivePush();
const tickets = createWebSocketTickets();
const demoKiosk = new DemoKiosk(ctx);
const alertFanout = createAlertFanout(ctx, live.broadcast);
wireEvents(ctx, { live, alertFanout, demoKiosk });
ctx.history.start(function* () {
  yield* ctx.source.states.entries();
  yield* ctx.kiosk.states.entries();
});

const app = createApp(ctx, { broadcast: live.broadcast, publicDir: path.join(ROOT, 'client', 'dist'), wsToken: () => tickets.issue() });
const server = http.createServer(express().use(BASE_PATH, app));
attachLivePush(server, live, {
  authorized: (req) => tickets.consume(req.url),
  statusPayload: ctx.statusPayload,
  onRadarWatch: () => ctx.kiosk.watchRadar(live.radarWatched()),
  path: `${BASE_PATH}/ws`,
});

const apply = () => applyConfig(ctx, { live, alertFanout, demoKiosk });
ctx.store.on('change', apply);
ctx.store.on('dashboard', (dashboard) => live.broadcast({ t: 'dashboard', dashboard }));
apply();

server.listen(Number(args.port), () => console.log(`HomeApp dev server (demo mode): http://localhost:${args.port}${BASE_PATH}/`));

// graceful shutdown: persist the history, then exit – at the latest after 2 s
for (const signal of ['SIGTERM', 'SIGINT']) {
  process.on(signal, () => {
    stopIntegrations(ctx);
    demoKiosk.stop();
    server.close(() => process.exit(0));
    setTimeout(() => process.exit(0), 2000).unref();
  });
}
