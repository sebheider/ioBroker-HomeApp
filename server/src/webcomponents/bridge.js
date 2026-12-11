/**
 * The server side of the web components (`@iobroker/web-components`) that ioBroker adapters bring.
 *
 * A web component runs in the page of the app and talks to ioBroker through the `socket` the host gives it
 * (`WebComponentSocket` of the package). HomeApp's page has no connection to ioBroker of its own, so the app
 * implements that socket on top of its own API: reading and writing go through the routes of
 * routes/webcomponents.js, the subscriptions through the live WebSocket (app/live.js). This class does the work
 * behind both, with the adapter object of web:
 *
 *   catalog()        the instances that bring web components (their `common.webComponents`) and all instance ids
 *   getState / setState / getObject / objectView / getHistory / sendTo
 *                    one call each, with the rights of the user logged in at web
 *   connect / message / disconnect, onStateChange / onObjectChange
 *                    the subscriptions of one browser and the changes pushed to it
 *
 * Rights: a web component may only do what the user could do with web's own socket. js-controller checks the
 * user given in `options` when a state or an object is read or written; it does not check subscriptions, the
 * history and `sendTo`, so the bridge checks them itself: a subscribed id is pushed only if the user may read
 * it, the history only of a state the user may read, `sendTo` only for administrators and members of a group
 * with "sendto" (as web's socket). Secrets never leave the server: the system secret, the certificates, the
 * password hashes and second factors of the users, and the protected and encrypted settings of the instances
 * are removed from every object (see {@link sanitizeObject}).
 */
import { LocalizedError, errorText } from '../i18n/index.js';
import { SubscriptionCounter } from '../util/subscriptions.js';
import * as timers from '../util/timers.js';

const INSTANCE_PREFIX = 'system.adapter.';
/** An instance id such as `ping.0`. */
const INSTANCE = /^[a-z0-9][a-z0-9_-]*\.\d+$/;
/** An object type for the object view, such as `instance` or `state`. */
const OBJECT_TYPE = /^[a-z]{1,30}$/;
/** Longest id or pattern a browser may send. */
const MAX_ID_LENGTH = 512;
/** Most ids in one subscription message, and most subscriptions (states + objects) of one browser. */
const MAX_IDS_PER_MESSAGE = 500;
const MAX_SUBSCRIPTIONS = 2000;
/** How long the answer "may this user read this id" is reused, and the most answers kept. */
const ACCESS_MAX_AGE_MS = 60_000;
const MAX_ACCESS_ENTRIES = 5000;
/** State changes for one browser are collected this long and then pushed as one message. */
const PUSH_DELAY_MS = 50;
/** How long an instance has to answer a `sendTo`. */
const SEND_TO_TIMEOUT_MS = 20_000;
/** Longest command name of a `sendTo`. */
const MAX_COMMAND_LENGTH = 100;
/** Most objects an object view returns. */
const MAX_VIEW_OBJECTS = 20_000;
/** Options of a history query (`ioBroker.GetHistoryOptions`) that are passed on; plain values only. */
const HISTORY_OPTIONS = [
  'instance',
  'start',
  'end',
  'step',
  'count',
  'from',
  'ack',
  'q',
  'user',
  'addId',
  'limit',
  'ignoreNull',
  'sessionId',
  'aggregate',
  'returnNewestEntries',
  'percentile',
  'quantile',
  'integralUnit',
  'integralInterpolation',
  'removeBorderValues',
  'round',
];
/** js-controller's error text for a missing permission (ERROR_PERMISSION). */
const PERMISSION_ERROR = 'permissionError';

const isPermissionError = (err) => String(err?.message ?? err).includes(PERMISSION_ERROR);

/**
 * An error answer of the bridge.
 *
 * @param {number} status HTTP status
 * @param {string} key catalog key
 * @param {Record<string, unknown>} [values]
 * @returns {LocalizedError}
 */
const failure = (status, key, values) => new LocalizedError(key, values, { status });

/**
 * Whether `id` is an id or a pattern a browser may use: text up to {@link MAX_ID_LENGTH} characters without
 * control characters.
 *
 * @param {unknown} id
 * @returns {id is string}
 */
// eslint-disable-next-line no-control-regex
export const isValidId = (id) => typeof id === 'string' && id.length > 0 && id.length <= MAX_ID_LENGTH && !/[\u0000-\u001f]/.test(id);

/**
 * Whether a subscription pattern may be used: a valid id that does not start with `*` (that would be every
 * datapoint of the installation).
 *
 * @param {unknown} pattern
 * @returns {pattern is string}
 */
const isValidPattern = (pattern) => isValidId(pattern) && !pattern.startsWith('*');

/**
 * Turns an ioBroker pattern (`*` matches anything) into a test for ids.
 *
 * @param {string} pattern e.g. `ping.0.*`
 * @returns {(id: string) => boolean}
 */
export function patternTest(pattern) {
  if (!pattern.includes('*')) {
    return (id) => id === pattern;
  }
  const re = new RegExp(`^${pattern.replace(/[.+?^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*')}$`);
  return (id) => re.test(id);
}

/**
 * A copy of an object without its secrets: the system secret, the certificates, the password hash and the
 * second factor of a user, and the settings an instance protects or encrypts (`protectedNative`,
 * `encryptedNative`).
 *
 * @param {ioBroker.Object|null|undefined} obj
 * @returns {ioBroker.Object|null}
 */
export function sanitizeObject(obj) {
  if (!obj || typeof obj !== 'object') {
    return null;
  }
  const copy = structuredClone(obj);
  if (copy.native && typeof copy.native === 'object') {
    const hidden = [
      ...(Array.isArray(copy.protectedNative) ? copy.protectedNative : []),
      ...(Array.isArray(copy.encryptedNative) ? copy.encryptedNative : []),
    ];
    for (const key of hidden) {
      delete copy.native[key];
    }
    if (copy._id === 'system.config') {
      delete copy.native.secret;
    }
    if (copy._id === 'system.certificates') {
      copy.native = {};
    }
  }
  if (copy.type === 'user' && copy.common && typeof copy.common === 'object') {
    delete copy.common.password;
    delete copy.common.externalAuthentication;
  }
  return copy;
}

/**
 * The options of a history query that are passed on (plain values only).
 *
 * @param {unknown} options from the browser
 * @returns {Record<string, string|number|boolean>}
 */
function historyOptions(options) {
  const out = {};
  if (!options || typeof options !== 'object') {
    return out;
  }
  for (const key of HISTORY_OPTIONS) {
    const value = options[key];
    if (
      key !== 'user' &&
      (typeof value === 'string' || typeof value === 'boolean' || (typeof value === 'number' && Number.isFinite(value)))
    ) {
      out[key] = value;
    }
  }
  return out;
}

/**
 * The state a browser wants to write: `{val, ack}` with a plain value (an object or array is written as JSON,
 * like web's socket clients do).
 *
 * @param {unknown} state `{val, ack}` from the browser
 * @returns {{val: ioBroker.StateValue, ack: boolean}}
 */
function settableState(state) {
  if (!state || typeof state !== 'object' || !('val' in state)) {
    throw failure(400, 'webComponents.badRequest');
  }
  const { val } = state;
  const plain = val === null || typeof val === 'string' || typeof val === 'boolean' || (typeof val === 'number' && Number.isFinite(val));
  return { val: plain ? val : JSON.stringify(val), ack: state.ack === true };
}

/**
 * @typedef {object} BridgeRights
 * @property {(userId: string) => Promise<boolean>} isAdministrator administrators are not checked further
 * @property {(userId: string) => Promise<boolean>} maySendTo whether the user may send messages to instances
 * @property {(userId: string, kind: 'state'|'object', operation: string) => Promise<boolean>} mayAccess whether the
 *   groups of the user grant an operation (js-controller only checks the ACL of an object, see
 *   IoBrokerSource#mayAccess)
 */

/**
 * @typedef {object} BridgeClient one browser connection
 * @property {import('ws').WebSocket} ws
 * @property {string|undefined} user the ioBroker user of the connection
 * @property {Map<string, (id: string) => boolean>} states subscribed state patterns
 * @property {Map<string, (id: string) => boolean>} objects subscribed object patterns
 * @property {Record<string, ioBroker.State>} pending state changes not pushed yet
 * @property {unknown} timer push timer
 * @property {Promise<void>} objectQueue object changes are pushed in the order they came
 */

/** The server side of the web components: one instance per app, shared by all browsers. */
export class WebComponentBridge {
  /** @type {ioBroker.Adapter|null} */
  #adapter;
  /** @type {BridgeRights|null} */
  #rights;
  /** @type {SubscriptionCounter|null} */
  #states;
  /** @type {SubscriptionCounter|null} */
  #objects;
  /** @type {Map<import('ws').WebSocket, BridgeClient>} */
  #clients = new Map();
  /** `kind \n user \n id` -> whether the user may read it, and when that was checked */
  #access = new Map();

  /**
   * @param {object} [options]
   * @param {ioBroker.Adapter|null} [options.adapter] the adapter object of web (none: no ioBroker, e.g. the dev server)
   * @param {BridgeRights|null} [options.rights] the rights checks (IoBrokerSource)
   * @param {SubscriptionCounter|null} [options.stateSubscriptions] the state subscriptions shared with the
   *   configuration (IoBrokerSource#subscriptions)
   */
  constructor({ adapter = null, rights = null, stateSubscriptions = null } = {}) {
    this.#adapter = adapter;
    this.#rights = rights;
    this.#states = stateSubscriptions;
    this.#objects = adapter
      ? new SubscriptionCounter(
          async (patterns) => {
            for (const pattern of patterns) {
              await adapter.subscribeForeignObjectsAsync(pattern);
            }
          },
          async (patterns) => {
            for (const pattern of patterns) {
              await adapter.unsubscribeForeignObjectsAsync(pattern);
            }
          },
        )
      : null;
  }

  /** Whether ioBroker is there (not on the development server). */
  get available() {
    return Boolean(this.#adapter);
  }

  /**
   * The adapter object, or an error answer without ioBroker.
   *
   * @returns {ioBroker.Adapter}
   */
  #need() {
    if (!this.#adapter) {
      throw failure(503, 'webComponents.notAvailable');
    }
    return this.#adapter;
  }

  /**
   * Turns an error of ioBroker into an error answer: 403 for a missing permission, 502 otherwise.
   *
   * @param {unknown} err
   * @returns {LocalizedError}
   */
  #answer(err) {
    if (err instanceof LocalizedError) {
      return err;
    }
    return isPermissionError(err)
      ? failure(403, 'webComponents.noPermission')
      : failure(502, 'webComponents.failed', { error: errorText(err) });
  }

  /**
   * Whether the user is an administrator (or there is no user to check: the development server).
   *
   * @param {string|undefined} user
   * @returns {Promise<boolean>}
   */
  async #isAdmin(user) {
    return !user || !this.#rights || (await this.#rights.isAdministrator(user).catch(() => false));
  }

  /**
   * Whether the groups of the user grant an operation, as web's socket checks it before every call:
   * js-controller only checks the ACL of the object, and a datapoint without an object or without an ACL is open
   * to every user there.
   *
   * @param {string|undefined} user
   * @param {'state'|'object'} kind
   * @param {string} operation `read`, `write` or `list`
   * @returns {Promise<boolean>}
   */
  async #allowed(user, kind, operation) {
    if (await this.#isAdmin(user)) {
      return true;
    }
    return this.#rights.mayAccess(/** @type {string} */ (user), kind, operation).catch(() => false);
  }

  /**
   * Whether the user may read a state or an object: their groups allow it and js-controller does (cached for a
   * while).
   *
   * @param {'state'|'object'} kind
   * @param {string|undefined} user
   * @param {string} id
   * @returns {Promise<boolean>}
   */
  async #mayRead(kind, user, id) {
    if (await this.#isAdmin(user)) {
      return true;
    }
    if (!(await this.#allowed(user, kind, 'read'))) {
      return false;
    }
    const key = `${kind}\n${user}\n${id}`;
    const known = this.#access.get(key);
    if (known && Date.now() - known.at < ACCESS_MAX_AGE_MS) {
      return known.ok;
    }
    const adapter = this.#need();
    const ok = await (kind === 'state' ? adapter.getForeignStateAsync(id, { user }) : adapter.getForeignObjectAsync(id, { user })).then(
      () => true,
      () => false,
    );
    if (this.#access.size >= MAX_ACCESS_ENTRIES) {
      this.#access.clear();
    }
    this.#access.set(key, { ok, at: Date.now() });
    return ok;
  }

  /**
   * The instances that bring web components and the ids of all instances (for settings of the type
   * `instance`).
   *
   * @returns {Promise<{instances: {_id: string, common: {name: string, version?: string, webComponents: unknown[]}}[],
   *   allInstances: string[]}>}
   */
  async catalog() {
    if (!this.#adapter) {
      return { instances: [], allInstances: [] };
    }
    const view = await this.#adapter.getObjectViewAsync('system', 'instance', {
      startkey: INSTANCE_PREFIX,
      endkey: `${INSTANCE_PREFIX}香`,
    });
    const instances = [];
    const allInstances = [];
    for (const { value: obj } of view?.rows ?? []) {
      if (typeof obj?._id !== 'string' || !obj._id.startsWith(INSTANCE_PREFIX)) {
        continue;
      }
      allInstances.push(obj._id.slice(INSTANCE_PREFIX.length));
      const webComponents = obj.common?.webComponents;
      if (Array.isArray(webComponents) && webComponents.length) {
        instances.push({ _id: obj._id, common: { name: obj.common.name, version: obj.common.version, webComponents } });
      }
    }
    return { instances, allInstances: allInstances.sort() };
  }

  /**
   * Reads a state with the rights of the user.
   *
   * @param {string|undefined} user
   * @param {unknown} id
   * @returns {Promise<ioBroker.State|null>}
   */
  async getState(user, id) {
    if (!isValidId(id)) {
      throw failure(400, 'webComponents.badRequest');
    }
    const adapter = this.#need();
    if (!(await this.#allowed(user, 'state', 'read'))) {
      throw failure(403, 'webComponents.noPermission');
    }
    try {
      return (await adapter.getForeignStateAsync(id, user ? { user } : undefined)) ?? null;
    } catch (err) {
      throw this.#answer(err);
    }
  }

  /**
   * Writes a state with the rights of the user: their groups must allow writing states, and the datapoint must
   * have an object of the type `state` (js-controller would let anybody write one without an object or ACL).
   *
   * @param {string|undefined} user
   * @param {unknown} id
   * @param {unknown} state `{val, ack}`
   */
  async setState(user, id, state) {
    if (!isValidId(id) || id.includes('*')) {
      throw failure(400, 'webComponents.badRequest');
    }
    const adapter = this.#need();
    if (!(await this.#allowed(user, 'state', 'write'))) {
      throw failure(403, 'webComponents.noPermission');
    }
    const obj = await adapter.getForeignObjectAsync(id).catch(() => null);
    if (obj?.type !== 'state') {
      throw failure(404, 'webComponents.unknownState', { id });
    }
    const value = settableState(state);
    try {
      await adapter.setForeignStateAsync(id, value, user ? { user } : undefined);
    } catch (err) {
      throw this.#answer(err);
    }
  }

  /**
   * Reads an object with the rights of the user, without its secrets.
   *
   * @param {string|undefined} user
   * @param {unknown} id
   * @returns {Promise<ioBroker.Object|null>}
   */
  async getObject(user, id) {
    if (!isValidId(id)) {
      throw failure(400, 'webComponents.badRequest');
    }
    const adapter = this.#need();
    if (!(await this.#allowed(user, 'object', 'read'))) {
      throw failure(403, 'webComponents.noPermission');
    }
    try {
      return sanitizeObject(await adapter.getForeignObjectAsync(id, user ? { user } : undefined));
    } catch (err) {
      throw this.#answer(err);
    }
  }

  /**
   * The objects of a type between two ids (`getObjectViewSystem` of the socket), keyed by their id, with the
   * rights of the user and without their secrets.
   *
   * @param {string|undefined} user
   * @param {unknown} type e.g. `instance`
   * @param {unknown} [start] first id
   * @param {unknown} [end] last id
   * @returns {Promise<Record<string, ioBroker.Object>>}
   */
  async objectView(user, type, start, end) {
    if (typeof type !== 'string' || !OBJECT_TYPE.test(type)) {
      throw failure(400, 'webComponents.badRequest');
    }
    const startkey = typeof start === 'string' ? start.slice(0, MAX_ID_LENGTH) : '';
    const endkey = typeof end === 'string' && end ? end.slice(0, MAX_ID_LENGTH) : '香';
    const adapter = this.#need();
    if (!(await this.#allowed(user, 'object', 'list'))) {
      throw failure(403, 'webComponents.noPermission');
    }
    try {
      const view = await adapter.getObjectViewAsync('system', type, { startkey, endkey }, user ? { user } : undefined);
      const out = {};
      for (const { value: obj } of (view?.rows ?? []).slice(0, MAX_VIEW_OBJECTS)) {
        // keyed by the object id: the `config` view keys its rows by name
        if (typeof obj?._id === 'string') {
          out[obj._id] = sanitizeObject(obj);
        }
      }
      return out;
    } catch (err) {
      throw this.#answer(err);
    }
  }

  /**
   * The history of a state the user may read (through the instance in `options.instance`, else the default
   * history instance of the system).
   *
   * @param {string|undefined} user
   * @param {unknown} id
   * @param {unknown} options `ioBroker.GetHistoryOptions`
   * @returns {Promise<unknown[]>}
   */
  async getHistory(user, id, options) {
    if (!isValidId(id) || id.includes('*')) {
      throw failure(400, 'webComponents.badRequest');
    }
    const opts = historyOptions(options);
    if (opts.instance !== undefined && (typeof opts.instance !== 'string' || !INSTANCE.test(opts.instance))) {
      throw failure(400, 'webComponents.badRequest');
    }
    const adapter = this.#need();
    if (!(await this.#mayRead('state', user, id))) {
      throw failure(403, 'webComponents.noPermission');
    }
    try {
      return await new Promise((resolve, reject) => {
        adapter.getHistory(id, opts, (err, result) =>
          err ? reject(err instanceof Error ? err : new Error(String(err))) : resolve(result ?? []),
        );
      });
    } catch (err) {
      throw this.#answer(err);
    }
  }

  /**
   * Sends a message to an instance and returns its answer, if the user may send messages.
   *
   * @param {string|undefined} user
   * @param {unknown} instance e.g. `ping.0`
   * @param {unknown} command
   * @param {unknown} [data]
   * @returns {Promise<unknown>} the answer of the instance (null for none)
   */
  async sendTo(user, instance, command, data) {
    if (
      typeof instance !== 'string' ||
      !INSTANCE.test(instance) ||
      typeof command !== 'string' ||
      !command ||
      command.length > MAX_COMMAND_LENGTH
    ) {
      throw failure(400, 'webComponents.badRequest');
    }
    const adapter = this.#need();
    if (user && this.#rights && !(await this.#rights.maySendTo(user).catch(() => false))) {
      throw failure(403, 'webComponents.noSendTo');
    }
    try {
      // js-controller hands the user on to the instance (`obj.user` of the message), so it can check it too
      return (await adapter.sendToAsync(instance, command, data, { timeout: SEND_TO_TIMEOUT_MS, ...(user ? { user } : {}) })) ?? null;
    } catch (err) {
      if (/timeout/i.test(String(err?.message ?? err))) {
        throw failure(504, 'webComponents.timeout', { instance });
      }
      throw this.#answer(err);
    }
  }

  /* ---------------------------------------------------------------- subscriptions */

  /**
   * A browser connected to the live WebSocket.
   *
   * @param {import('ws').WebSocket} ws
   * @param {string|undefined} user the ioBroker user of the connection
   */
  connect(ws, user) {
    this.#clients.set(ws, { ws, user, states: new Map(), objects: new Map(), pending: {}, timer: null, objectQueue: Promise.resolve() });
  }

  /**
   * A message of a browser: `{t: 'wc', op: 'sub'|'unsub'|'objSub'|'objUnsub', ids: string[]}`.
   *
   * @param {import('ws').WebSocket} ws
   * @param {{t?: unknown, op?: unknown, ids?: unknown}} msg
   * @returns {boolean} whether the message was one of the bridge
   */
  message(ws, msg) {
    if (msg?.t !== 'wc') {
      return false;
    }
    const client = this.#clients.get(ws);
    if (!client || !this.#adapter || !Array.isArray(msg.ids)) {
      return true;
    }
    const ids = msg.ids.slice(0, MAX_IDS_PER_MESSAGE).filter(isValidPattern);
    switch (msg.op) {
      case 'sub':
        void this.#subscribe(client, 'states', ids);
        break;
      case 'unsub':
        this.#unsubscribe(client, 'states', ids);
        break;
      case 'objSub':
        void this.#subscribe(client, 'objects', ids);
        break;
      case 'objUnsub':
        this.#unsubscribe(client, 'objects', ids);
        break;
    }
    return true;
  }

  /**
   * A browser left: its subscriptions end.
   *
   * @param {import('ws').WebSocket} ws
   */
  disconnect(ws) {
    const client = this.#clients.get(ws);
    if (!client) {
      return;
    }
    this.#clients.delete(ws);
    timers.clearTimeout(client.timer);
    this.#unsubscribe(client, 'states', [...client.states.keys()]);
    this.#unsubscribe(client, 'objects', [...client.objects.keys()]);
  }

  /** Ends all connections' subscriptions (the app stops). */
  stop() {
    for (const ws of [...this.#clients.keys()]) {
      this.disconnect(ws);
    }
    this.#access.clear();
  }

  /**
   * Adds subscriptions of a browser. For the states it may read, the browser gets their current values right
   * away, so a component catches up after the connection came back.
   *
   * @param {BridgeClient} client
   * @param {'states'|'objects'} kind
   * @param {string[]} ids valid patterns
   */
  async #subscribe(client, kind, ids) {
    const held = client[kind];
    const room = MAX_SUBSCRIPTIONS - client.states.size - client.objects.size;
    const fresh = [...new Set(ids)].filter((id) => !held.has(id)).slice(0, Math.max(0, room));
    for (const id of fresh) {
      held.set(id, patternTest(id));
    }
    const counter = kind === 'states' ? this.#states : this.#objects;
    await counter?.add(fresh).catch(() => {});
    if (kind !== 'states') {
      return;
    }
    for (const id of ids.filter((x) => !x.includes('*'))) {
      if (!this.#clients.has(client.ws) || !(await this.#mayRead('state', client.user, id))) {
        continue;
      }
      const state = await this.#adapter.getForeignStateAsync(id).catch(() => null);
      if (state) {
        this.#queue(client, id, state);
      }
    }
  }

  /**
   * Removes subscriptions of a browser.
   *
   * @param {BridgeClient} client
   * @param {'states'|'objects'} kind
   * @param {string[]} ids
   */
  #unsubscribe(client, kind, ids) {
    const held = client[kind];
    const gone = ids.filter((id) => held.delete(id));
    if (gone.length) {
      const counter = kind === 'states' ? this.#states : this.#objects;
      void counter?.remove(gone).catch(() => {});
    }
  }

  /**
   * Queues a state for a browser; the queue is pushed {@link PUSH_DELAY_MS} after its first entry. An older
   * state does not replace a newer one that is queued already.
   *
   * @param {BridgeClient} client
   * @param {string} id
   * @param {ioBroker.State} state
   */
  #queue(client, id, state) {
    const queued = client.pending[id];
    if (queued && (queued.ts ?? 0) > (state.ts ?? 0)) {
      return;
    }
    client.pending[id] = state;
    client.timer ??= timers.setTimeout(() => {
      const states = client.pending;
      client.pending = {};
      client.timer = null;
      if (client.ws.readyState === 1) {
        client.ws.send(JSON.stringify({ t: 'wcStates', states }));
      }
    }, PUSH_DELAY_MS);
  }

  /**
   * A state changed in ioBroker (every change web receives): pushed to the browsers that subscribed it and
   * may read it.
   *
   * @param {string} id
   * @param {ioBroker.State|null|undefined} state
   */
  onStateChange(id, state) {
    if (!state) {
      return;
    }
    for (const client of this.#clients.values()) {
      if (![...client.states.values()].some((matches) => matches(id))) {
        continue;
      }
      void this.#mayRead('state', client.user, id).then((ok) => ok && this.#clients.has(client.ws) && this.#queue(client, id, state));
    }
  }

  /**
   * An object changed in ioBroker: pushed, without its secrets, to the browsers that subscribed it and may
   * read it (a deleted object as `null`).
   *
   * @param {string} id
   * @param {ioBroker.Object|null|undefined} obj
   */
  onObjectChange(id, obj) {
    for (const client of this.#clients.values()) {
      if (![...client.objects.values()].some((matches) => matches(id))) {
        continue;
      }
      // in order: a deletion must not overtake the change before it while that is still being checked
      client.objectQueue = client.objectQueue.then(async () => {
        const ok = !obj || (await this.#mayRead('object', client.user, id));
        if (ok && client.ws.readyState === 1) {
          client.ws.send(JSON.stringify({ t: 'wcObject', id, obj: sanitizeObject(obj) }));
        }
      });
    }
  }
}
