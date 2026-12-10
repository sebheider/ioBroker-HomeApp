/**
 * Development server: runs HomeApp outside of ioBroker, in demo mode (simulated installation).
 *
 * Inside ioBroker, the app runs as an extension of the web adapter (lib/web.js) and talks to ioBroker
 * through web's adapter object. For working on the frontend without an ioBroker installation this script
 * builds the same app (server/src/app/runtime.js), mounts it below /homeapp on a plain HTTP server, serves
 * the live push WebSocket at /homeapp/ws and always shows the sample installation. Writes go to the
 * simulated datapoints. It is not part of the adapter package.
 *
 * Usage:
 *   node scripts/dev-server.mjs [--port 8099] [--data ./data]
 *   npm --prefix src-www run dev     # Vite on :5173 proxies /homeapp/api and /homeapp/ws to this server
 */
import http from 'node:http';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { fileURLToPath } from 'node:url';
import express from 'express';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
/** Mount point of the app, the same as inside the web adapter. */
const BASE_PATH = '/homeapp';
/** On SIGINT / SIGTERM the process ends at the latest after this time, even if connections stay open. */
const SHUTDOWN_TIMEOUT_MS = 2000;

const { values: args } = parseArgs({
  options: {
    port: { type: 'string', default: '8099' },
    data: { type: 'string', default: path.join(ROOT, 'data') },
  },
});

// read by server/src/config/paths.js when the server modules are imported
globalThis[Symbol.for('homeapp.dataDir')] = path.resolve(args.data);
const { createHomeApp } = await import('../server/src/app/runtime.js');

const homeApp = createHomeApp({ publicDir: path.join(ROOT, 'src-www', 'dist') });
const { store } = homeApp.ctx;
// without ioBroker only the sample installation has data
if (!store.isDemo) {
  store.commit({ ...store.raw, demo: true });
}

const server = http.createServer(express().use(BASE_PATH, homeApp.app));
homeApp.start(server, `${BASE_PATH}/ws`);
server.listen(Number(args.port), () => console.log(`HomeApp dev server (demo mode): http://localhost:${args.port}${BASE_PATH}/`));

// graceful shutdown: persist the history, then exit
for (const signal of ['SIGTERM', 'SIGINT']) {
  process.on(signal, () => {
    homeApp.stop();
    server.close(() => process.exit(0));
    setTimeout(() => process.exit(0), SHUTDOWN_TIMEOUT_MS).unref();
  });
}
