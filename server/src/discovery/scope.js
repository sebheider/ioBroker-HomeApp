/**
 * Limiting the automatic discovery to a part of the installation.
 *
 * Large installations propose far too many devices at once. The settings page therefore lets the user pick
 * object folders (`hue.0`, `zigbee.0.Kitchen`), ioBroker rooms (`enum.rooms.*`) and functions
 * (`enum.functions.*`), and runs the discovery step by step over these parts.
 *
 * The discovery itself always runs over the whole installation (so composite devices, rooms and the
 * "one datapoint – one device" rule stay the same as without a filter); the scope only drops the proposals
 * that lie outside. Within one kind the selections are alternatives (room A or room B), the kinds narrow each
 * other (folder `hue.0` and room "Kitchen").
 */
import { objectName } from './names.js';

/**
 * @typedef {object} DiscoveryScope
 * @property {string[]} [folders] object id prefixes, e.g. `hue.0` or `zigbee.0.Kitchen`
 * @property {string[]} [rooms] room enum ids (`enum.rooms.kitchen`)
 * @property {string[]} [functions] function enum ids (`enum.functions.light`)
 */

/** Object id prefixes that never hold devices. */
const SKIPPED_ROOTS = new Set(['system', 'enum', 'script', '_design']);

/** Kinds of a scope in the order of the answer. */
const KINDS = ['folders', 'rooms', 'functions'];

/**
 * Cleans a scope sent by a browser: only lists of non-empty strings are kept.
 *
 * @param {unknown} raw the scope of the request body
 * @returns {DiscoveryScope|null} null when nothing limits the discovery
 */
export function normalizeScope(raw) {
  if (!raw || typeof raw !== 'object') {
    return null;
  }
  const scope = {};
  for (const kind of KINDS) {
    const list = Array.isArray(raw[kind]) ? raw[kind].filter((x) => typeof x === 'string' && x.trim()).map((x) => x.trim()) : [];
    if (list.length) {
      scope[kind] = [...new Set(list)];
    }
  }
  return Object.keys(scope).length ? scope : null;
}

/**
 * True if `id` is `prefix` itself or lies below it.
 *
 * @param {string} id
 * @param {string} prefix
 */
const below = (id, prefix) => id === prefix || id.startsWith(`${prefix}.`);

/**
 * The members of the given enums (a member may be a state, a channel or a device).
 *
 * @param {Map<string, object>} objects
 * @param {string[]} enumIds
 * @returns {string[]}
 */
const membersOf = (objects, enumIds) => enumIds.flatMap((id) => objects.get(id)?.common?.members || []);

/**
 * Predicate telling whether a datapoint lies inside the scope.
 *
 * @param {Map<string, object>} objects the objects of the installation (incl. the enums)
 * @param {DiscoveryScope} scope
 * @returns {(id: string) => boolean}
 */
export function scopeMatcher(objects, scope) {
  const tests = [];
  if (scope.folders?.length) {
    tests.push(scope.folders);
  }
  for (const kind of ['rooms', 'functions']) {
    if (scope[kind]?.length) {
      // an enum without members matches nothing (rather than everything)
      tests.push(membersOf(objects, scope[kind]));
    }
  }
  return (id) => tests.every((prefixes) => prefixes.some((p) => below(id, p)));
}

/**
 * Drops the parts of a discovery proposal outside the scope: devices (and the rooms only they used), scene
 * actions, the PV system and the weather station. A device is inside when one of its datapoints is.
 *
 * @param {Awaited<ReturnType<typeof import('../discovery.js').discover>>} proposal result of `discover()`
 * @param {Map<string, object>} objects the objects the discovery ran over
 * @param {DiscoveryScope|null} scope
 * @returns {typeof proposal} the limited proposal (the input when the scope is null)
 */
export function applyScope(proposal, objects, scope) {
  if (!scope) {
    return proposal;
  }
  const inside = scopeMatcher(objects, scope);
  const anyInside = (states) => Object.values(states || {}).some((id) => id && inside(id));
  const devices = proposal.devices.filter((d) => anyInside(d.states));
  const usedRooms = new Set(devices.map((d) => d.room));
  const scenes = proposal.scenes.map((s) => ({ ...s, actions: s.actions.filter((a) => inside(a.state)) })).filter((s) => s.actions.length);
  const adapters = new Set(devices.flatMap((d) => Object.values(d.states).map((id) => id.split('.')[0])));
  return {
    ...proposal,
    rooms: proposal.rooms.filter((r) => usedRooms.has(r.id)),
    devices,
    scenes,
    energy: proposal.energy && anyInside(proposal.energy.states) ? proposal.energy : null,
    weather: proposal.weather && anyInside(proposal.weather.states) ? proposal.weather : null,
    integrations: (proposal.integrations || []).filter((i) => adapters.has(i.adapter)),
  };
}

/**
 * What a discovery can be limited to: the object folders (adapter instances and the level below them), the
 * ioBroker rooms and functions – each with the number of datapoints inside, entries without any left out.
 *
 * @param {Map<string, object>} objects the objects of the installation
 * @param {string} [locale] language of translated names
 * @returns {{folders: Array<{id: string, name: string, count: number}>, rooms: Array<{id: string, name: string,
 *   count: number}>, functions: Array<{id: string, name: string, count: number}>}}
 */
export function discoveryScopes(objects, locale) {
  const states = [...objects].filter(([, o]) => !o.common || o.type === 'state').map(([id]) => id);
  const stateSet = new Set(states);
  const folderCount = new Map();
  for (const id of states) {
    const parts = id.split('.');
    if (parts.length < 3 || SKIPPED_ROOTS.has(parts[0])) {
      continue;
    }
    const instance = parts.slice(0, 2).join('.');
    folderCount.set(instance, (folderCount.get(instance) ?? 0) + 1);
    const sub = parts.slice(0, 3).join('.');
    if (parts.length > 3 && !stateSet.has(sub)) {
      folderCount.set(sub, (folderCount.get(sub) ?? 0) + 1);
    }
  }
  const nameOf = (id) => objectName(objects.get(id)?.common?.name, locale) || '';
  const folders = [...folderCount]
    .map(([id, count]) => ({ id, name: nameOf(id), count }))
    .sort((a, b) => a.id.localeCompare(b.id, undefined, { numeric: true }));

  // enum id -> number of datapoints inside (a member may be a state or one of its parents)
  const enumIds = new Map();
  for (const [id, o] of objects) {
    if ((id.startsWith('enum.rooms.') || id.startsWith('enum.functions.')) && Array.isArray(o.common?.members)) {
      for (const m of o.common.members) {
        enumIds.set(m, [...(enumIds.get(m) ?? []), id]);
      }
    }
  }
  const enumCount = new Map();
  for (const id of states) {
    const hit = new Set();
    for (let p = id; p.includes('.'); p = p.slice(0, p.lastIndexOf('.'))) {
      enumIds.get(p)?.forEach((e) => hit.add(e));
    }
    hit.forEach((e) => enumCount.set(e, (enumCount.get(e) ?? 0) + 1));
  }
  const enums = (prefix) =>
    [...enumCount]
      .filter(([id]) => id.startsWith(prefix))
      .map(([id, count]) => ({ id, name: nameOf(id) || id.slice(prefix.length), count }))
      .sort((a, b) => a.name.localeCompare(b.name, locale));

  return { folders, rooms: enums('enum.rooms.'), functions: enums('enum.functions.') };
}
