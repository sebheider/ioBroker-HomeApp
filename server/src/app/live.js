/**
 * Live push to the browsers over a WebSocket on /ws: state changes (collected and sent in batches), status,
 * notifications, printer, Spotify … and the live radar frames for browsers that show the radar page.
 *
 * Every connection has a language (`?lang=` of the handshake, else its Accept-Language header, else the
 * server language; the browser updates it with `{t: 'locale', locale}`). Messages may contain localized
 * texts (see i18n/index.js); a broadcast renders them once per language in use and sends each browser the
 * rendering in its own language.
 */
import { WebSocketServer } from 'ws';
import crypto from 'node:crypto';
import { foreignRequest } from '../auth.js';
import { getServerLocale, localizedSerializer, negotiate, normalizeLocale, stringifyLocalized } from '../i18n/index.js';

const PUSH_DELAY_MS = 80; // state changes are collected this long before they are pushed
const HEARTBEAT_MS = 30000;
const TICKET_TTL_MS = 60_000;

/** Issues one-use tickets so browser WebSocket handshakes do not need to carry web-login headers. */
export function createWebSocketTickets() {
  const tickets = new Map();
  return {
    issue() {
      const now = Date.now();
      for (const [ticket, expires] of tickets) if (expires <= now) tickets.delete(ticket);
      const ticket = crypto.randomBytes(32).toString('hex');
      tickets.set(ticket, now + TICKET_TTL_MS);
      return ticket;
    },
    consume(requestUrl) {
      const ticket = new URL(requestUrl || '/', 'http://localhost').searchParams.get('token');
      const expires = ticket && tickets.get(ticket);
      if (!expires || expires <= Date.now()) return false;
      tickets.delete(ticket);
      return true;
    },
    clear() {
      tickets.clear();
    },
  };
}

/**
 * Language of a new connection: `?lang=` of the handshake URL, else the Accept-Language header, else the
 * server language. (Browsers can not set headers on a WebSocket, so the app passes its language in the URL.)
 * @param {import('node:http').IncomingMessage|undefined} req the upgrade request
 */
export function connectionLocale(req) {
  let requested = null;
  try {
    requested = new URL(req?.url || '/', 'http://localhost').searchParams.get('lang');
  } catch {
    /* malformed URL: fall through to the header */
  }
  return normalizeLocale(requested) ?? negotiate(req?.headers?.['accept-language']);
}

/** The WebSocket server (not yet attached to the HTTP server, see {@link attachLivePush}) and its senders. */
export function createLivePush() {
  const wss = new WebSocketServer({ noServer: true });
  /** Sends a message to every connected browser, with its localized texts in the language of each browser. */
  const broadcast = (msg) => {
    const serialize = localizedSerializer(msg);
    for (const c of wss.clients) if (c.readyState === 1) c.send(serialize(c.locale ?? getServerLocale()));
  };

  // State changes are collected for 80 ms and sent as one message, so a burst of
  // changes (e.g. a scene) causes a single browser update instead of dozens.
  let pending = {};
  let flushTimer = null;
  /** Drops changes that were not pushed yet (they belong to the previous source after a configuration change). */
  function dropPendingStates() {
    clearTimeout(flushTimer);
    flushTimer = null;
    pending = {};
  }
  function queueState(id, entry) {
    pending[id] = entry;
    flushTimer ??= setTimeout(() => {
      broadcast({ t: 'states', states: pending });
      pending = {};
      flushTimer = null;
    }, PUSH_DELAY_MS);
  }

  // live radar frames only go to the browsers that show the radar page (up to four per second and agent)
  function sendRadar(agent, frame) {
    const data = JSON.stringify({ t: 'radar', agent, frame });
    for (const c of wss.clients) if (c.radarWatch && c.readyState === 1) c.send(data);
  }
  /** True while at least one browser shows the radar page. */
  const radarWatched = () => [...wss.clients].some((c) => c.radarWatch);

  return { wss, broadcast, dropPendingStates, queueState, sendRadar, radarWatched };
}

/**
 * Serves the WebSocket of `live` on the /ws path of `server`, with the same authentication as the REST API.
 *
 * The server may be shared: inside ioBroker.web, web's own socket server upgrades every request, whatever its
 * path, and a second WebSocket server upgrading the same socket throws (which ends the web process). So the
 * upgrades of `path` are taken out in `server.emit`, before any 'upgrade' listener sees them.
 * @param {{authorized: (header: string|undefined) => boolean, statusPayload: () => object, onRadarWatch: () => void}} opts
 *   `onRadarWatch` is called whenever a browser opens or leaves the radar page
 * @returns {() => void} detaches the WebSocket from `server` again and closes all connections
 */
export function attachLivePush(server, { wss }, { authorized, statusPayload, onRadarWatch, path = '/ws' }) {
  const isLivePath = (req) => {
    try {
      return new URL(req.url || '/', 'http://localhost').pathname === path;
    } catch {
      return false;
    }
  };
  const upgrade = (req, socket, head) => {
    if (!authorized(req) || foreignRequest(req.headers)) {
      socket.write('HTTP/1.1 401 Unauthorized\r\n\r\n');
      return socket.destroy();
    }
    try {
      wss.handleUpgrade(req, socket, head, (ws) => wss.emit('connection', ws, req));
    } catch {
      socket.destroy();
    }
  };
  let attached = true;
  const originalEmit = server.emit;
  const emit = function (event, ...args) {
    if (attached && event === 'upgrade' && isLivePath(args[0])) {
      upgrade(...args);
      return true;
    }
    return originalEmit.call(this, event, ...args);
  };
  server.emit = emit;
  // Node treats a request as an upgrade only while the server has an 'upgrade' listener
  const keepUpgrades = () => {};
  server.on('upgrade', keepUpgrades);
  wss.on('connection', (ws, req) => {
    ws.isAlive = true;
    ws.radarWatch = false;
    ws.locale = connectionLocale(req);
    ws.on('pong', () => (ws.isAlive = true));
    // A broken connection (e.g. an invalid frame) emits 'error'; without a listener that would crash the
    // whole process. 'close' follows on its own.
    ws.on('error', () => {});
    // Messages of the browser: `{t: 'radar', watch}` while it shows the radar page, `{t: 'locale', locale}`
    // when the user switches the language.
    ws.on('message', (data) => {
      let msg;
      try {
        msg = JSON.parse(String(data));
      } catch {
        return;
      }
      if (msg?.t === 'radar') {
        ws.radarWatch = msg.watch === true;
        onRadarWatch();
      } else if (msg?.t === 'locale') {
        ws.locale = normalizeLocale(msg.locale) ?? ws.locale;
      }
    });
    ws.on('close', () => {
      ws.radarWatch = false;
      onRadarWatch();
    });
    ws.send(stringifyLocalized({ t: 'status', status: statusPayload() }, ws.locale).json);
  });
  // Heartbeat: connections that do not answer a ping are dropped, so dead browser tabs do not pile up.
  const heartbeat = setInterval(() => {
    for (const ws of wss.clients) {
      if (!ws.isAlive) {
        ws.terminate();
        continue;
      }
      ws.isAlive = false;
      ws.ping();
    }
  }, HEARTBEAT_MS);
  return () => {
    attached = false;
    // if someone wrapped emit after us, ours stays in their chain and just passes everything on
    if (server.emit === emit) server.emit = originalEmit;
    server.off('upgrade', keepUpgrades);
    clearInterval(heartbeat);
    for (const ws of wss.clients) ws.close();
    wss.close();
  };
}
