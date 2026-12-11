/**
 * Routes of the web components of ioBroker adapters (see webcomponents/bridge.js): the catalog and the calls of
 * the `socket` the app gives a component. Every call runs with the rights of the user logged in at web.
 *
 *   GET  /api/webcomponents           instances that bring web components, ids of all instances
 *   GET  /api/wc/state?id=            read a state
 *   POST /api/wc/state                write a state            {id, state: {val, ack}}
 *   GET  /api/wc/object?id=           read an object
 *   GET  /api/wc/view?type=&start=&end=   objects of a type (`getObjectViewSystem`)
 *   GET  /api/wc/history?id=&options= history of a state (options as JSON)
 *   POST /api/wc/sendto               message to an instance  {instance, command, data}
 *
 * The subscriptions run over the live WebSocket (`{t: 'wc', …}`, see app/live.js).
 */
import { httpError, jsonRoute } from './respond.js';

/**
 * Parses the JSON of a query parameter.
 *
 * @param {unknown} text
 * @returns {unknown} the value, or an empty object for nothing
 */
function queryJson(text) {
  if (typeof text !== 'string' || !text) {
    return {};
  }
  try {
    return JSON.parse(text);
  } catch {
    throw httpError(400, 'webComponents.badRequest');
  }
}

/**
 * Registers the routes.
 *
 * @param {import('express').Express} app
 * @param {object} deps
 * @param {import('../webcomponents/bridge.js').WebComponentBridge} deps.bridge
 * @param {((req: import('express').Request) => string|undefined)|undefined} deps.userOf the ioBroker user of a request
 */
export function registerWebComponentRoutes(app, { bridge, userOf }) {
  const user = (req) => userOf?.(req);
  const body = (req) => (req.body && typeof req.body === 'object' ? req.body : {});

  app.get(
    '/api/webcomponents',
    jsonRoute(() => bridge.catalog()),
  );
  app.get(
    '/api/wc/state',
    jsonRoute(async (req) => ({ state: await bridge.getState(user(req), req.query.id) })),
  );
  app.post(
    '/api/wc/state',
    jsonRoute(async (req) => {
      await bridge.setState(user(req), body(req).id, body(req).state);
      return { ok: true };
    }),
  );
  app.get(
    '/api/wc/object',
    jsonRoute(async (req) => ({ object: await bridge.getObject(user(req), req.query.id) })),
  );
  app.get(
    '/api/wc/view',
    jsonRoute(async (req) => ({ objects: await bridge.objectView(user(req), req.query.type, req.query.start, req.query.end) })),
  );
  app.get(
    '/api/wc/history',
    jsonRoute(async (req) => ({ result: await bridge.getHistory(user(req), req.query.id, queryJson(req.query.options)) })),
  );
  app.post(
    '/api/wc/sendto',
    jsonRoute(async (req) => ({ result: await bridge.sendTo(user(req), body(req).instance, body(req).command, body(req).data) })),
  );
}
