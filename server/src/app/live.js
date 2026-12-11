/**
 * Live push to the browsers over a WebSocket: state changes (collected and sent in batches), status,
 * notifications, printer, Spotify … and the live radar frames for the browsers that show the radar page.
 *
 * Flow: {@link createLivePush} creates the WebSocket server and its senders (used by events.js and
 * notifications.js); {@link attachLivePush} serves it on a path of an HTTP server – inside ioBroker on
 * web's server. The browser first fetches a one-time ticket over the authenticated REST API
 * (`GET /api/ws-token`, see {@link createWebSocketTickets}) and presents it in the handshake URL, because
 * the WebSocket upgrade does not pass web's login.
 *
 * Every connection has a language (`?lang=` of the handshake, else its Accept-Language header, else the
 * server language; the browser updates it with `{t: 'locale', locale}`). Messages may contain localized
 * texts (see i18n/index.js); a broadcast renders them once per language in use and sends each browser the
 * rendering in its own language.
 */
import crypto from 'node:crypto';
import { WebSocket, WebSocketServer } from 'ws';
import { foreignRequest } from '../auth.js';
import { getServerLocale, localizedSerializer, negotiate, normalizeLocale, stringifyLocalized } from '../i18n/index.js';
import * as timers from '../util/timers.js';

/** State changes are collected this long and then pushed as one message. */
const PUSH_DELAY_MS = 80;
/** Connections are pinged this often; one that did not answer the previous ping is dropped. */
const HEARTBEAT_MS = 30_000;
/** A WebSocket ticket must be used within this time. */
const TICKET_TTL_MS = 60_000;
/** Random bytes of a WebSocket ticket. */
const TICKET_BYTES = 32;

/**
 * The URL of a request (relative to a dummy origin), or null if it can not be parsed.
 *
 * @param {string|undefined} url request URL such as `/homeapp/ws?token=…`
 * @returns {URL|null}
 */
function parseRequestUrl(url) {
  try {
    return new URL(url || '/', 'http://localhost');
  } catch {
    return null;
  }
}

/**
 * One-use tickets for the WebSocket handshake: browsers can not send the login of the web adapter with a
 * WebSocket, so they fetch a ticket over the authenticated REST API first and pass it as `?token=`.
 *
 * @returns {{issue: (user?: string) => string, consume: (requestUrl: string|undefined) => {user: string|undefined}|null,
 *   clear: () => void}} `issue` creates a ticket for the ioBroker user of the request (the connection gets the
 *   user's rights for the web components), `consume` validates the ticket of a handshake URL, invalidates it and
 *   returns its user, `clear` forgets all tickets (on shutdown)
 */
export function createWebSocketTickets() {
  /** ticket -> {expires, user} */
  const tickets = new Map();
  return {
    issue(user) {
      const now = Date.now();
      for (const [ticket, { expires }] of tickets) {
        if (expires <= now) {
          tickets.delete(ticket);
        }
      }
      const ticket = crypto.randomBytes(TICKET_BYTES).toString('hex');
      tickets.set(ticket, { expires: now + TICKET_TTL_MS, user });
      return ticket;
    },
    consume(requestUrl) {
      const ticket = parseRequestUrl(requestUrl)?.searchParams.get('token');
      const entry = ticket ? tickets.get(ticket) : undefined;
      if (!entry || entry.expires <= Date.now()) {
        return null;
      }
      tickets.delete(ticket);
      return { user: entry.user };
    },
    clear() {
      tickets.clear();
    },
  };
}

/**
 * Language of a new connection: `?lang=` of the handshake URL, else the Accept-Language header, else the
 * server language. (Browsers can not set headers on a WebSocket, so the app passes its language in the URL.)
 *
 * @param {import('node:http').IncomingMessage|undefined} req the upgrade request
 * @returns {string} a supported locale
 */
export function connectionLocale(req) {
  const requested = parseRequestUrl(req?.url)?.searchParams.get('lang');
  return normalizeLocale(requested) ?? negotiate(req?.headers?.['accept-language']);
}

/**
 * Creates the WebSocket server (not yet attached to an HTTP server, see {@link attachLivePush}) and its senders.
 *
 * @returns {{wss: WebSocketServer, broadcast: (msg: object) => void, dropPendingStates: () => void,
 *   queueState: (id: string, entry: object) => void, sendRadar: (agent: string, frame: object) => void,
 *   radarWatched: () => boolean}}
 */
export function createLivePush() {
  const wss = new WebSocketServer({ noServer: true });
  const openClients = () => [...wss.clients].filter((client) => client.readyState === WebSocket.OPEN);

  /**
   * Sends a message to every connected browser, with its localized texts in the language of each browser.
   *
   * @param {object} msg the message (`t` is its type), may contain localized texts
   */
  const broadcast = (msg) => {
    const serialize = localizedSerializer(msg);
    for (const client of openClients()) {
      client.send(serialize(client.locale ?? getServerLocale()));
    }
  };

  // A burst of changes (e.g. a scene) causes a single browser update instead of dozens.
  let pending = {};
  let flushTimer = null;
  /** Drops the changes not pushed yet (they belong to the previous source after a configuration change). */
  function dropPendingStates() {
    timers.clearTimeout(flushTimer);
    flushTimer = null;
    pending = {};
  }
  /**
   * Queues a state change; the queue is pushed {@link PUSH_DELAY_MS} after its first entry.
   *
   * @param {string} id datapoint id
   * @param {{val: unknown, ts: number, ack: boolean}} entry the new state of the datapoint
   */
  function queueState(id, entry) {
    pending[id] = entry;
    flushTimer ??= timers.setTimeout(() => {
      const states = pending;
      dropPendingStates();
      broadcast({ t: 'states', states });
    }, PUSH_DELAY_MS);
  }

  /**
   * Sends a live radar frame of a wall display to the browsers that show the radar page (up to 4/s per agent).
   *
   * @param {string} agent id of the wall display agent
   * @param {object} frame the radar frame (see kiosk/readings.js `cleanRadar`)
   */
  function sendRadar(agent, frame) {
    const data = JSON.stringify({ t: 'radar', agent, frame });
    for (const client of openClients()) {
      if (client.radarWatch) {
        client.send(data);
      }
    }
  }
  /** True while at least one browser shows the radar page. */
  const radarWatched = () => [...wss.clients].some((client) => client.radarWatch);

  return { wss, broadcast, dropPendingStates, queueState, sendRadar, radarWatched };
}

/**
 * Serves the WebSocket of `live` on `path` of `server`.
 *
 * The server may be shared: inside ioBroker.web, web's own socket server upgrades every request, whatever its
 * path, and a second WebSocket server upgrading the same socket throws (which ends the web process). So the
 * upgrades of `path` are taken out in `server.emit`, before any 'upgrade' listener sees them.
 *
 * @param {import('node:http').Server} server
 * @param {{wss: WebSocketServer}} live result of {@link createLivePush}
 * @param {object} options
 * @param {(req: import('node:http').IncomingMessage) => boolean} options.authorized whether a handshake may
 *   connect (e.g. it carries a valid ticket)
 * @param {() => object} options.statusPayload status sent to every new connection
 * @param {() => void} options.onRadarWatch called whenever a browser opens or leaves the radar page
 * @param {(ws: import('ws').WebSocket, req: import('node:http').IncomingMessage) => void} [options.onConnection]
 *   called for every new connection
 * @param {(ws: import('ws').WebSocket, msg: object) => void} [options.onMessage] called with every message of a
 *   browser that the live push does not handle itself
 * @param {(ws: import('ws').WebSocket) => void} [options.onClose] called when a connection ends
 * @param {string} [options.path] path of the WebSocket
 * @returns {() => void} detaches the WebSocket from `server` again and closes all connections
 */
export function attachLivePush(
  server,
  { wss },
  { authorized, statusPayload, onRadarWatch, onConnection, onMessage, onClose, path = '/ws' },
) {
  const upgrade = (req, socket, head) => {
    // a foreign page must not open a connection with the browser's credentials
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
  const releaseUpgrades = interceptUpgrades(server, (req) => parseRequestUrl(req.url)?.pathname === path, upgrade);

  wss.on('connection', (ws, req) => {
    ws.isAlive = true;
    ws.radarWatch = false;
    ws.locale = connectionLocale(req);
    ws.on('pong', () => (ws.isAlive = true));
    // A broken connection (e.g. an invalid frame) emits 'error'; without a listener that would crash the
    // whole process. 'close' follows on its own.
    ws.on('error', () => {});
    ws.on('message', (data) => handleClientMessage(ws, data, onRadarWatch, onMessage));
    ws.on('close', () => {
      ws.radarWatch = false;
      onRadarWatch();
      onClose?.(ws);
    });
    onConnection?.(ws, req);
    ws.send(stringifyLocalized({ t: 'status', status: statusPayload() }, ws.locale).json);
  });

  // dead browser tabs do not pile up: a connection that did not answer the previous ping is dropped
  const heartbeat = timers.setInterval(() => {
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
    releaseUpgrades();
    timers.clearInterval(heartbeat);
    for (const ws of wss.clients) {
      ws.close();
    }
    wss.close();
  };
}

/**
 * Routes the upgrade requests that `matches` accepts to `upgrade`, ahead of every 'upgrade' listener of
 * `server` (by wrapping `server.emit`).
 *
 * @param {import('node:http').Server} server the HTTP server whose upgrades are intercepted
 * @param {(req: import('node:http').IncomingMessage) => boolean} matches whether an upgrade request is ours
 * @param {(req: import('node:http').IncomingMessage, socket: import('node:stream').Duplex, head: Buffer) => void} upgrade
 *   handles a matching upgrade request
 * @returns {() => void} stops intercepting
 */
function interceptUpgrades(server, matches, upgrade) {
  let active = true;
  const originalEmit = server.emit;
  const emit = function (event, ...args) {
    if (active && event === 'upgrade' && matches(args[0])) {
      upgrade(...args);
      return true;
    }
    return originalEmit.call(this, event, ...args);
  };
  server.emit = emit;
  // Node treats a request as an upgrade only while the server has an 'upgrade' listener
  const keepUpgrades = () => {};
  server.on('upgrade', keepUpgrades);
  return () => {
    active = false;
    // if someone wrapped emit after us, ours stays in their chain and just passes everything on
    if (server.emit === emit) {
      server.emit = originalEmit;
    }
    server.off('upgrade', keepUpgrades);
  };
}

/**
 * A message of the browser: `{t: 'radar', watch}` while it shows the radar page, `{t: 'locale', locale}`
 * when the user switches the language. Anything else goes to `onMessage` (the web components, `{t: 'wc', …}`).
 *
 * @param {import('ws').WebSocket & {radarWatch?: boolean, locale?: string}} ws the connection of the browser
 * @param {import('ws').RawData} data the received message (JSON)
 * @param {() => void} onRadarWatch called when the browser opens or leaves the radar page
 * @param {((ws: import('ws').WebSocket, msg: object) => void)|undefined} onMessage gets the other messages
 */
function handleClientMessage(ws, data, onRadarWatch, onMessage) {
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
  } else if (msg && typeof msg === 'object') {
    onMessage?.(ws, msg);
  }
}
