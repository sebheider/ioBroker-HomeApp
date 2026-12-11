/**
 * ioBroker connection through the adapter object of the web adapter.
 *
 * HomeApp runs as an extension inside ioBroker.web (see lib/web.js). web hands every extension its own adapter
 * object, so HomeApp reads, subscribes and writes states directly in the ioBroker databases – there is no
 * network connection, no login and no token. Since web 9.5.0 the subscriptions made through that object belong
 * to the extension: web releases them when the extension stops. State changes reach HomeApp through the
 * `stateChange()` method of the extension, which forwards them to {@link IoBrokerSource#onStateChange}.
 *
 * Permissions: reading uses the rights of web (the dashboard shows exactly the datapoints its configuration
 * names). Writing happens with the rights of the user logged in at web (or web's default user when web runs
 * without authentication): js-controller checks the object ACL for the `user` option of every write, the same
 * way it does for the socket clients of web.
 *
 * Interface shared with the demo source (demo.js): `states` (Map), `objects` (Map), `discoveryObjects`,
 * `discoveryReady`, `connected`, `start/stop`, `setIds`, `set`, `read`, `search`, `status` and the events
 * `state`, `connection` and `objects`.
 */
import { EventEmitter } from 'node:events';
import { objectName } from './discovery/names.js';
import { LocalizedError, errorText } from './i18n/index.js';
import { analyseWrite, isAdministrator } from './permissions.js';
import { searchObjects } from './util/states.js';
import { SubscriptionCounter } from './util/subscriptions.js';

/** The object list (search, discovery, value types) is reloaded on demand when it is older than this. */
const OBJECTS_MAX_AGE_MS = 10 * 60 * 1000;
/** Object types besides states that the adapter-independent discovery needs. */
const DISCOVERY_TYPES = ['channel', 'device', 'enum'];
/** Objects whose ACL is checked at the same time by {@link IoBrokerSource#checkWriteAccess}. */
const ACL_BATCH = 20;
/** How long the group memberships of the rights checks are reused (they run for every changing request). */
const GROUPS_MAX_AGE_MS = 30 * 1000;
/** js-controller's error text for a missing permission (ERROR_PERMISSION). */
const PERMISSION_ERROR = 'permissionError';
/** Key range of an object view that covers every id. */
const allIds = () => ({ startkey: '', endkey: '\u9999' });

/**
 * Converts a value of the UI to the type of the target object, so a switch never writes "true" as text.
 *
 * @param {unknown} value
 * @param {string|undefined} type `common.type` of the object
 * @returns {unknown} the converted value (unchanged for unknown types and non-numeric numbers)
 */
export function coerce(value, type) {
  if (type === 'boolean') {
    return value === true || value === 1 || value === '1' || value === 'true';
  }
  if (type === 'number') {
    const n = Number(value);
    return Number.isFinite(n) ? n : value;
  }
  if (type === 'string') {
    return String(value);
  }
  return value;
}

/**
 * Search entry of a state object (what the datapoint search and the settings show).
 *
 * @param {string} id state id
 * @param {Partial<ioBroker.StateCommon>} [common] `common` of the state object
 * @returns {object} the search entry
 */
function searchEntry(id, common = {}) {
  return {
    id,
    name: objectName(common.name),
    type: common.type,
    role: common.role,
    unit: common.unit,
    write: common.write !== false,
    min: common.min,
    max: common.max,
    states: common.states && typeof common.states === 'object' && !Array.isArray(common.states) ? common.states : undefined,
  };
}

/**
 * True for js-controller's permission error, however it is wrapped.
 *
 * @param {unknown} err thrown value
 * @returns {boolean} true for a missing permission
 */
const isPermissionError = (err) => String(err?.message ?? err).includes(PERMISSION_ERROR);

/**
 * Status text for an object list that could not be loaded.
 *
 * @param {unknown} err thrown value
 * @returns {import('./i18n/index.js').I18nText} the localized status text
 */
const objectsNotLoaded = (err) => errorText(new LocalizedError('iobroker.objectsNotLoaded', { error: errorText(err) }));

/** States of ioBroker, read and written through the adapter object of the web adapter. */
export class IoBrokerSource extends EventEmitter {
  /** @type {ioBroker.Adapter|null} */
  #adapter;
  /** Ids subscribed in ioBroker right now. */
  #subscribed = new Set();
  /** Changes of the subscriptions run one after the other (see {@link setIds}). */
  #subscriptionQueue = Promise.resolve();
  /** Increased by every start / stop: answers of an older run are dropped. */
  #generation = 0;
  /** When the object list was loaded last (0 = never), and the load in progress. */
  #objectsLoadedAt = 0;
  #objectsLoading = null;
  /** The group objects of the last administrator check and when they were read. */
  #groups = { at: 0, list: null };

  /** @param {ioBroker.Adapter|null} adapter the adapter object web gave the extension (null: no ioBroker, e.g. the dev server) */
  constructor(adapter = null) {
    super();
    this.#adapter = adapter;
    this.kind = 'iobroker';
    /**
     * Holders of the state subscriptions: the configuration and the web components may subscribe the same id
     * (see util/subscriptions.js); null without ioBroker.
     */
    this.subscriptions = adapter
      ? new SubscriptionCounter(
          (ids) => adapter.subscribeForeignStatesAsync(ids),
          (ids) => adapter.unsubscribeForeignStatesAsync(ids),
        )
      : null;
    /** state id -> { val, ts, ack } of the subscribed states */
    this.states = new Map();
    /** state id -> search entry (name, type, role, unit, …) of the whole installation */
    this.objects = new Map();
    /** Full state, channel, device and enum objects for the adapter-independent discovery. */
    this.discoveryObjects = new Map();
    /** Resolves when the object list of the last load is complete. */
    this.discoveryReady = Promise.resolve();
    /** State ids the configuration needs. */
    this.wanted = new Set();
    this.connected = false;
    /** User-facing text of the last problem (localized), or null. */
    this.error = null;
  }

  /** Starts serving states: subscribes the wanted ids (see {@link setIds}) and loads the object list. */
  start() {
    this.stop();
    const generation = ++this.#generation;
    if (!this.#adapter) {
      this.error = errorText(new LocalizedError('iobroker.notAvailable'));
      this.emit('connection');
      return;
    }
    this.connected = true;
    this.error = null;
    this.emit('connection');
    this.#sync();
    void this.refreshObjects({ force: true }).then(() => generation === this.#generation && this.emit('connection'));
  }

  /** Stops serving states: unsubscribes everything and forgets the values (the object list is kept for the search). */
  stop() {
    this.#generation++;
    this.connected = false;
    this.states.clear();
    const subscribed = [...this.#subscribed];
    this.#subscribed.clear();
    if (subscribed.length && this.subscriptions) {
      this.#enqueue(() => this.subscriptions.remove(subscribed));
    }
  }

  /**
   * Sets the state ids the configuration needs and brings the subscriptions in line.
   *
   * @param {Iterable<string>} ids
   */
  setIds(ids) {
    this.wanted = new Set(ids);
    this.#sync();
  }

  /**
   * A state changed in ioBroker (called by the `stateChange()` of the web extension for every change web
   * receives, also of ids subscribed by others – only the wanted ones are kept).
   *
   * @param {string} id
   * @param {ioBroker.State|null|undefined} state
   */
  onStateChange(id, state) {
    if (!this.connected || !state || !this.wanted.has(id)) {
      return;
    }
    this.#applyState(id, state);
  }

  /**
   * Runs one subscription change after the previous one; failures are reported in the status.
   *
   * @param {() => Promise<unknown>} task the subscription change
   * @returns {Promise<unknown>} the queue including this change
   */
  #enqueue(task) {
    this.#subscriptionQueue = this.#subscriptionQueue.then(task).catch((err) => {
      this.error = errorText(err);
      this.emit('connection');
    });
    return this.#subscriptionQueue;
  }

  /** Subscribes and reads the newly wanted ids, unsubscribes the ones no longer needed. */
  #sync() {
    if (!this.connected) {
      return;
    }
    const generation = this.#generation;
    const added = [...this.wanted].filter((id) => !this.#subscribed.has(id));
    const removed = [...this.#subscribed].filter((id) => !this.wanted.has(id));
    for (const id of added) {
      this.#subscribed.add(id);
    }
    for (const id of removed) {
      this.#subscribed.delete(id);
      this.states.delete(id);
    }
    if (removed.length) {
      this.#enqueue(() => this.subscriptions.remove(removed));
    }
    if (!added.length) {
      return;
    }
    this.#enqueue(async () => {
      await this.subscriptions.add(added);
      const values = (await this.#adapter.getForeignStatesAsync(added)) ?? {};
      if (generation !== this.#generation) {
        return;
      }
      for (const [id, state] of Object.entries(values)) {
        // a change that arrived in between is newer than the value read here
        if (state && this.wanted.has(id) && !this.states.has(id)) {
          this.#applyState(id, state);
        }
      }
    });
  }

  /**
   * Stores a state and emits `state`.
   *
   * @param {string} id state id
   * @param {ioBroker.State} state the state from ioBroker
   */
  #applyState(id, state) {
    const entry = { val: state.val, ts: state.ts || Date.now(), ack: Boolean(state.ack) };
    this.states.set(id, entry);
    this.emit('state', id, entry);
  }

  /**
   * Loads the object list of the installation (datapoint search, discovery, value types) unless it is
   * fresh. Concurrent calls share one load; the promise is also available as `discoveryReady`. Failures are
   * reported in the status, the promise never rejects.
   *
   * @param {{force?: boolean}} [options] `force`: load even if the list is fresh
   * @returns {Promise<void>}
   */
  refreshObjects({ force = false } = {}) {
    if (!this.#adapter) {
      return Promise.resolve();
    }
    if (this.#objectsLoading) {
      return this.#objectsLoading;
    }
    if (!force && Date.now() - this.#objectsLoadedAt < OBJECTS_MAX_AGE_MS) {
      return Promise.resolve();
    }
    this.#objectsLoading = this.#loadObjects().finally(() => {
      this.#objectsLoading = null;
    });
    this.discoveryReady = this.#objectsLoading;
    return this.#objectsLoading;
  }

  /**
   * Loads the state objects (search entries and discovery) and the channel, device and enum objects (discovery
   * only). Without the state objects nothing is replaced; without the others the states alone are used.
   * Errors end up in the status, never in a rejection (the search refreshes in the background).
   */
  async #loadObjects() {
    try {
      const objects = new Map();
      const discovery = new Map();
      for (const row of await this.#objectView('state')) {
        const common = row.value?.common ?? {};
        objects.set(row.id, searchEntry(row.id, common));
        discovery.set(row.id, { ...row.value, _id: row.id, type: 'state', common });
      }
      const failed = await this.#addDiscoveryObjects(discovery);
      this.objects = objects;
      this.discoveryObjects = discovery;
      this.#objectsLoadedAt = Date.now();
      if (failed) {
        this.error = objectsNotLoaded(failed);
      } else if (this.connected) {
        this.error = null;
      }
      this.emit('objects');
      if (failed) {
        this.emit('connection');
      }
    } catch (err) {
      this.error = objectsNotLoaded(err);
      this.emit('connection');
    }
  }

  /**
   * Adds the channel, device and enum objects to `discovery`. A type that can not be read is skipped.
   *
   * @param {Map<string, object>} discovery object list of the discovery (changed in place)
   * @returns {Promise<unknown>} the first error, or null
   */
  async #addDiscoveryObjects(discovery) {
    let failed = null;
    for (const type of DISCOVERY_TYPES) {
      try {
        for (const row of await this.#objectView(type)) {
          discovery.set(row.id, { ...row.value, _id: row.id, type });
        }
      } catch (err) {
        failed ??= err;
      }
    }
    return failed;
  }

  /**
   * Rows (`{id, value}`) of the `system` object view of one object type.
   *
   * @param {string} type object type (`state`, `channel`, `device`, `enum`)
   * @returns {Promise<Array<{id: string, value: ioBroker.Object}>>} the rows
   */
  async #objectView(type) {
    return (await this.#adapter.getObjectViewAsync('system', type, allIds()))?.rows ?? [];
  }

  /**
   * Current value of any state (the discovery reads names and values with it).
   *
   * @param {string} id
   * @returns {Promise<unknown>} the value, or undefined if it can not be read
   */
  async read(id) {
    if (!this.#adapter) {
      return undefined;
    }
    try {
      return (await this.#adapter.getForeignStateAsync(id))?.val;
    } catch {
      return undefined;
    }
  }

  /**
   * Datapoint search over id and name (all terms must match); refreshes an outdated object list in the background.
   *
   * @param {unknown} q search terms
   * @param {number} [limit]
   */
  search(q, limit = 30) {
    void this.refreshObjects();
    return searchObjects(this.objects.values(), q, limit);
  }

  /**
   * Writes a command (`ack: false`) with the rights of `user`; the value is converted to the object's type.
   *
   * @param {string} id
   * @param {unknown} value
   * @param {{user?: string}} [options] `user`: ioBroker user id whose rights apply (e.g. `system.user.admin`)
   * @throws {LocalizedError} `iobroker.notAvailable` (503) while the source is not started,
   *   `iobroker.writeDenied` (403) when js-controller refuses the write for missing rights
   */
  async set(id, value, { user } = {}) {
    if (!this.#adapter || !this.connected) {
      throw new LocalizedError('iobroker.notAvailable', {}, { status: 503 });
    }
    const type = this.objects.get(id)?.type ?? (await this.#adapter.getForeignObjectAsync(id))?.common?.type;
    try {
      await this.#adapter.setForeignStateAsync(id, { val: coerce(value, type), ack: false }, user ? { user } : undefined);
    } catch (err) {
      if (isPermissionError(err)) {
        throw new LocalizedError('iobroker.writeDenied', {}, { status: 403, cause: err });
      }
      throw err;
    }
  }

  /**
   * Finds out for each id whether `userId` may write it: administrators may write everything, everybody else
   * needs a group with "state write" and the write bit of the object ACL that applies to them.
   * Reads only: the groups of the user and the `acl` of the objects.
   *
   * @param {string[]} ids
   * @param {string} userId e.g. `system.user.admin`
   * @returns {Promise<{userId: string, groups: string[], groupsAllowWrite: boolean, items: object[]}>}
   *   `items`: per id `{id, found, owner, ownerGroup, state, writable, reason}`
   * @throws {LocalizedError} `iobroker.notAvailable` (503) without an adapter
   */
  async checkWriteAccess(ids, userId) {
    if (!this.#adapter) {
      throw new LocalizedError('iobroker.notAvailable', {}, { status: 503 });
    }
    const groupObjects = Object.values((await this.#adapter.getForeignObjectsAsync('system.group.*', 'group')) ?? {});
    const mine = groupObjects.filter((group) => (group?.common?.members ?? []).includes(userId));
    const groups = mine.map((group) => group._id);
    const admin = isAdministrator(userId, groups);
    const groupsAllowWrite = admin || mine.some((group) => group?.common?.acl?.state?.write);
    const verdict = async (id) => {
      const object = await this.#adapter.getForeignObjectAsync(id).catch(() => null);
      const acl = object?.acl;
      const access = admin ? { writable: true, reason: 'admin' } : analyseWrite(acl, userId, groups, groupsAllowWrite);
      return { id, found: Boolean(object), owner: acl?.owner, ownerGroup: acl?.ownerGroup, state: acl?.state, ...access };
    };
    const items = [];
    for (let i = 0; i < ids.length; i += ACL_BATCH) {
      items.push(...(await Promise.all(ids.slice(i, i + ACL_BATCH).map(verdict))));
    }
    return { userId, groups, groupsAllowWrite, items };
  }

  /**
   * Whether `userId` is an ioBroker administrator: the user `admin` or a member of the group
   * `administrator` (see app/access.js). Without ioBroker or without a user (development server) true.
   *
   * @param {string|undefined} userId e.g. `system.user.anna`
   * @returns {Promise<boolean>}
   */
  async isAdministrator(userId) {
    if (!this.#adapter || !userId) {
      return true;
    }
    const groups = await this.#groupsOf(userId);
    return isAdministrator(
      userId,
      groups.map((group) => group._id),
    );
  }

  /**
   * Whether the groups of `userId` grant an operation, as web's socket checks it before every call: an
   * administrator, or a member of a group with `common.acl[kind][operation]` (e.g. "State permissions → write").
   * js-controller itself only checks the ACL of the object, and a datapoint without an object or without an ACL
   * is open to every user there – this is the check of the user's groups that must come first. Without ioBroker
   * or without a user (development server) true.
   *
   * @param {string|undefined} userId e.g. `system.user.anna`
   * @param {'state'|'object'|'other'} kind
   * @param {string} operation e.g. `read`, `write`, `list`, `sendto`
   * @returns {Promise<boolean>}
   */
  async mayAccess(userId, kind, operation) {
    if (!this.#adapter || !userId) {
      return true;
    }
    const groups = await this.#groupsOf(userId);
    return (
      isAdministrator(
        userId,
        groups.map((group) => group._id),
      ) || groups.some((group) => group?.common?.acl?.[kind]?.[operation] === true)
    );
  }

  /**
   * Whether `userId` may send messages to adapter instances (`sendTo`), as web's socket checks it: an
   * administrator, or a member of a group with "Other permissions -> sendto" (`common.acl.other.sendto`).
   * Without ioBroker or without a user (development server) true.
   *
   * @param {string|undefined} userId e.g. `system.user.anna`
   * @returns {Promise<boolean>}
   */
  async maySendTo(userId) {
    if (!this.#adapter || !userId) {
      return true;
    }
    const groups = await this.#groupsOf(userId);
    return (
      isAdministrator(
        userId,
        groups.map((group) => group._id),
      ) || groups.some((group) => group?.common?.acl?.other?.sendto === true)
    );
  }

  /**
   * Whether `userId` may operate the home through HomeApp (switch, run scenes, acknowledge notifications,
   * control the 3D printer or Spotify …): an administrator, or a member of a group that may write states
   * (`common.acl.state.write`, "State permissions → write" in Admin). A user without that right may only look.
   * This also covers what ioBroker does not check itself, like the printer and Spotify; what is only simulated
   * stays open (see app/access.js). Without ioBroker or without a user (development server) true.
   *
   * @param {string|undefined} userId e.g. `system.user.anna`
   * @returns {Promise<boolean>}
   */
  async mayOperate(userId) {
    if (!this.#adapter || !userId) {
      return true;
    }
    const groups = await this.#groupsOf(userId);
    return (
      isAdministrator(
        userId,
        groups.map((group) => group._id),
      ) || groups.some((group) => group?.common?.acl?.state?.write === true)
    );
  }

  /**
   * The ioBroker groups `userId` is a member of (the list of all groups is reused for a while: the checks run
   * for every changing request).
   *
   * @param {string} userId e.g. `system.user.anna`
   * @returns {Promise<ioBroker.GroupObject[]>}
   */
  async #groupsOf(userId) {
    if (!this.#groups.list || Date.now() - this.#groups.at > GROUPS_MAX_AGE_MS) {
      const list = Object.values((await this.#adapter.getForeignObjectsAsync('system.group.*', 'group')) ?? {});
      this.#groups = { at: Date.now(), list };
    }
    return this.#groups.list.filter((group) => (group?.common?.members ?? []).includes(userId));
  }

  /**
   * The instances of the given ioBroker adapters and whether they run, e.g. for `navimow`:
   * `[{ id: 'navimow.0', enabled: true, alive: true }]`. Adapters without an instance get an empty list.
   *
   * @param {string[]} adapters adapter names
   * @returns {Promise<Map<string, {id: string, enabled: boolean, alive: boolean}[]>|null>} null without ioBroker
   */
  async adapterInstances(adapters) {
    if (!this.#adapter) {
      return null;
    }
    const wanted = new Set(adapters);
    const prefix = 'system.adapter.';
    const view = await this.#adapter.getObjectViewAsync('system', 'instance', { startkey: prefix, endkey: `${prefix}\u9999` });
    const instances = (view?.rows ?? [])
      .map((row) => ({ id: row.id.slice(prefix.length), enabled: row.value?.common?.enabled !== false }))
      .filter(({ id }) => wanted.has(id.split('.')[0]));
    const alive = instances.length
      ? ((await this.#adapter.getForeignStatesAsync(instances.map(({ id }) => `${prefix}${id}.alive`))) ?? {})
      : {};
    const result = new Map(adapters.map((name) => [name, []]));
    for (const instance of instances) {
      result.get(instance.id.split('.')[0]).push({ ...instance, alive: alive[`${prefix}${instance.id}.alive`]?.val === true });
    }
    return result;
  }

  /** Connection info for the status display of the browser. */
  status() {
    return { connected: this.connected, error: this.error, objects: this.objects.size };
  }
}
