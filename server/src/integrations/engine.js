/**
 * Applies integration profiles (see profiles.js) to one discovery run.
 *
 * For every profile the engine finds the units of its adapter (`units`), then creates per unit
 *   - devices from the `devices` templates,
 *   - one sensor per datapoint of the `sensors` template,
 * and from the first unit of the profile
 *   - the `energy` section (PV system) and
 *   - the datapoint mapping of the weather block (`weatherStates`).
 * Only datapoints that exist are mapped. The result is a proposal like the rest of the discovery.
 *
 * Device template fields:
 *   when        relative datapoints that must exist for the template to apply
 *   type        device type of the app
 *   id          id template: {unit} last segment of the base, {path} base without the adapter name,
 *               {base} the whole base (all slugged)
 *   name        { read?: datapoint holding the name, fallback: text/key, format?: text/key with {name} }
 *   room        { named: text/key } | { fromName: true } (the read name is the room); default: guessed
 *   states      device field -> relative datapoint, a list of alternatives (first existing wins) or
 *               "{instance}.<path>" for a datapoint of the adapter instance (e.g. its connection state)
 *   options     static device options
 *   optionsFromObjects  option -> { state, attribute, default }: taken from the object of a datapoint
 *   modes       { state, labels: { <state text>: [label, icon] }, targets?: { <state text>: setpoint field } }:
 *               mode buttons from the `common.states` list of the mode datapoint
 *   fanModes    { state, labels: { <state text>: label } }: fan speed choices the same way
 */
import { parentOf, slug } from '../discovery/names.js';

/**
 * Base of the unit a matching state id belongs to, or null.
 *
 * @param {string} id state id that matches an anchor of the profile
 * @param {string} rule base rule of the profile: `parent`, `device` or `strip:<suffix>`
 * @returns {string|null} the base, null if the id does not end with the suffix
 */
function baseOf(id, rule) {
  if (rule === 'parent') {
    return parentOf(id);
  }
  if (rule === 'device') {
    return id.split('.').slice(0, 3).join('.');
  }
  const suffix = rule.slice('strip:'.length);
  return id.endsWith(suffix) ? id.slice(0, -suffix.length) : null;
}

/**
 * The units of a profile in the installation, sorted by base.
 *
 * @param {object} profile compiled profile
 * @param {Map<string, object>} byId the states of the installation
 * @returns {{base: string, instance: string}[]}
 */
export function unitsOf(profile, byId) {
  const { anchor, base: rule, accept, first } = profile.units;
  const bases = new Set();
  for (const id of byId.keys()) {
    if (!anchor.some((re) => re.test(id))) {
      continue;
    }
    const base = baseOf(id, rule);
    if (base) {
      bases.add(base);
    }
  }
  let list = [...bases].sort();
  if (accept) {
    list = list.filter((base) => accept.basePattern?.test(base) || (accept.anyState ?? []).some((key) => byId.has(`${base}.${key}`)));
  }
  if (first) {
    list = list.slice(0, 1);
  }
  return list.map((base) => ({ base, instance: base.split('.').slice(0, 2).join('.') }));
}

/**
 * Absolute datapoint of a relative path of a unit.
 *
 * @param {{base: string, instance: string}} unit unit of the profile (see unitsOf)
 * @param {string} path datapoint relative to the base, or `{instance}.<path>`
 * @returns {string} the datapoint id
 */
const absolute = (unit, path) =>
  path.startsWith('{instance}') ? `${unit.instance}${path.slice('{instance}'.length)}` : `${unit.base}.${path}`;

/**
 * The first existing datapoint of a state spec (a path or a list of alternatives); undefined if none exists.
 *
 * @param {{base: string, instance: string}} unit unit of the profile (see unitsOf)
 * @param {string|string[]} spec relative datapoint or list of alternatives
 * @param {Map<string, object>} byId the states of the installation
 * @returns {string|undefined} the datapoint id
 */
function existing(unit, spec, byId) {
  for (const path of Array.isArray(spec) ? spec : [spec]) {
    const id = absolute(unit, path);
    if (byId.has(id)) {
      return id;
    }
  }
  return undefined;
}

/**
 * Device id from a template.
 *
 * @param {string} template id template with `{unit}`, `{path}`, `{base}` and further placeholders
 * @param {{base: string, instance: string}} unit unit of the profile (see unitsOf)
 * @param {Record<string, string>} [values] further placeholder values (e.g. `key` of a sensor)
 * @returns {string} the device id
 */
function deviceId(template, unit, values = {}) {
  const segments = unit.base.split('.');
  const fill = { unit: slug(segments.at(-1)), path: slug(segments.slice(1).join('_')), base: slug(unit.base), ...values };
  return template.replace(/\{(\w+)\}/g, (match, key) => fill[key] ?? match);
}

/**
 * Mapping field -> datapoint of all existing datapoints of a states spec.
 *
 * @param {{base: string, instance: string}} unit unit of the profile (see unitsOf)
 * @param {Record<string, string|string[]>} specs field -> relative datapoint or list of alternatives
 * @param {Map<string, object>} byId the states of the installation
 * @returns {Record<string, string>} field -> datapoint id
 */
function mapStates(unit, specs, byId) {
  const states = {};
  for (const [field, spec] of Object.entries(specs)) {
    const id = existing(unit, spec, byId);
    if (id) {
      states[field] = id;
    }
  }
  return states;
}

/**
 * Mode buttons from the `common.states` of the mode datapoint; unknown modes keep their text.
 *
 * @param {{state: string, labels?: Record<string, string[]>, targets?: Record<string, string>}} spec `modes` of the template
 * @param {{base: string, instance: string}} unit unit of the profile (see unitsOf)
 * @param {object} ctx discovery context (see DiscoveryContext)
 * @param {Map<string, object>} ctx.byId the states of the installation
 * @param {(key: string, values?: object) => string} ctx.t catalog text in the language of the run
 * @returns {Array<{value: string, label: string, icon: string, target?: string}>} the mode buttons
 */
function modeOptions(spec, unit, { byId, t }) {
  const object = byId.get(absolute(unit, spec.state));
  return Object.entries(object?.states || {}).map(([value, text]) => {
    const known = spec.labels?.[text];
    const target = spec.targets && Object.hasOwn(spec.targets, text) ? spec.targets[text] : undefined;
    return { value, label: known ? t(known[0]) : text, icon: known?.[1] ?? 'sparkles', ...(target ? { target } : {}) };
  });
}

/**
 * Plain choices (e.g. fan speeds) from the `common.states` of a datapoint.
 *
 * @param {{state: string, labels?: Record<string, string>}} spec `fanModes` of the template
 * @param {{base: string, instance: string}} unit unit of the profile (see unitsOf)
 * @param {object} ctx discovery context (see DiscoveryContext)
 * @param {Map<string, object>} ctx.byId the states of the installation
 * @param {(key: string, values?: object) => string} ctx.t catalog text in the language of the run
 * @returns {Array<{value: string, label: string}>} the choices
 */
function choiceOptions(spec, unit, { byId, t }) {
  const object = byId.get(absolute(unit, spec.state));
  return Object.entries(object?.states || {}).map(([value, text]) => ({ value, label: spec.labels?.[text] ? t(spec.labels[text]) : text }));
}

/**
 * Options of a device: static ones, values of datapoint objects, mode and fan choices.
 *
 * @param {object} template device template of the profile
 * @param {{base: string, instance: string}} unit unit of the profile (see unitsOf)
 * @param {import('../discovery.js').DiscoveryContext} ctx discovery context
 * @returns {Record<string, unknown>} the device options
 */
function deviceOptions(template, unit, ctx) {
  const options = { ...(template.options ?? {}) };
  for (const [key, { state, attribute, default: fallback }] of Object.entries(template.optionsFromObjects ?? {})) {
    options[key] = ctx.byId.get(absolute(unit, state))?.[attribute] ?? fallback;
  }
  if (template.modes) {
    options.modes = modeOptions(template.modes, unit, ctx);
  }
  if (template.fanModes) {
    options.fanModes = choiceOptions(template.fanModes, unit, ctx);
  }
  return options;
}

/**
 * Name of a device: read from a datapoint, else the fallback text, optionally formatted.
 *
 * @param {{read?: string, fallback?: string, format?: string}} [spec] `name` of the template
 * @param {{base: string, instance: string}} unit unit of the profile (see unitsOf)
 * @param {object} ctx discovery context (see DiscoveryContext)
 * @param {(id: string) => Promise<unknown>} ctx.read current value of a state
 * @param {(key: string, values?: object) => string} ctx.t catalog text in the language of the run
 * @returns {Promise<{plain: string, name: string}>} the plain (read or fallback) and the formatted name
 */
async function deviceName(spec = {}, unit, { read, t }) {
  const raw = spec.read ? await read(absolute(unit, spec.read)) : undefined;
  const plain = raw ? String(raw) : t(spec.fallback ?? '');
  return { plain, name: spec.format ? t(spec.format, { name: plain }) : plain };
}

/**
 * Room key of a device.
 *
 * @param {{named?: string, fromName?: boolean}|undefined} spec `room` of the template
 * @param {{plain: string, name: string}} name name of the device (see deviceName)
 * @param {import('../discovery/names.js').RoomBook} rooms rooms of the discovery run
 * @returns {{room: string, floor: string|null}} the room key
 */
function roomOf(spec, name, rooms) {
  if (spec?.named) {
    return rooms.named(spec.named);
  }
  if (spec?.fromName) {
    return rooms.key(name.plain);
  }
  return rooms.guess(name.name);
}

/**
 * Adds the devices of the templates that apply to a unit; returns how many were added.
 *
 * @param {object} profile compiled profile
 * @param {{base: string, instance: string}} unit unit of the profile (see unitsOf)
 * @param {import('../discovery.js').DiscoveryContext} ctx discovery context
 * @returns {Promise<number>} number of devices added
 */
async function addDevices(profile, unit, ctx) {
  let added = 0;
  for (const template of profile.devices ?? []) {
    if (!(template.when ?? []).every((path) => ctx.byId.has(absolute(unit, path)))) {
      continue;
    }
    const states = mapStates(unit, template.states, ctx.byId);
    if (!Object.keys(states).length) {
      continue;
    }
    const name = await deviceName(template.name, unit, ctx);
    ctx.add(
      { id: deviceId(template.id, unit), type: template.type, name: name.name, states, options: deviceOptions(template, unit, ctx) },
      roomOf(template.room, name, ctx.rooms),
    );
    added++;
  }
  return added;
}

/**
 * Adds one sensor per existing datapoint of the sensors template; returns how many were added.
 *
 * @param {object} profile compiled profile
 * @param {{base: string, instance: string}} unit unit of the profile (see unitsOf)
 * @param {object} ctx discovery context (see DiscoveryContext)
 * @param {Map<string, object>} ctx.byId the states of the installation
 * @param {import('../discovery/names.js').RoomBook} ctx.rooms rooms of the discovery run
 * @param {(device: object, roomKey: object) => boolean} ctx.add adds a device (see DiscoveryContext)
 * @param {(key: string, values?: object) => string} ctx.t catalog text in the language of the run
 * @returns {number} number of sensors added
 */
function addSensors(profile, unit, { byId, rooms, add, t }) {
  const spec = profile.sensors;
  if (!spec) {
    return 0;
  }
  const template = spec.legacyIds?.[unit.base] ?? spec.id;
  let added = 0;
  for (const { state, name, kind } of spec.list) {
    const id = existing(unit, state, byId);
    if (!id) {
      continue;
    }
    const text = t(name);
    const room = spec.room?.named ? rooms.named(spec.room.named) : rooms.guess(text);
    add({ id: deviceId(template, unit, { key: state }), type: 'sensor', name: text, states: { value: id }, options: { kind } }, room);
    added++;
  }
  return added;
}

/**
 * The energy section of a unit, or null if none of its datapoints exists.
 *
 * @param {object} profile compiled profile
 * @param {{base: string, instance: string}} unit unit of the profile (see unitsOf)
 * @param {Map<string, object>} byId the states of the installation
 * @returns {object|null} the energy section
 */
function energyOf(profile, unit, byId) {
  if (!profile.energy) {
    return null;
  }
  const states = mapStates(unit, profile.energy.states, byId);
  if (!Object.keys(states).length) {
    return null;
  }
  return { enabled: true, batteryInvert: Boolean(profile.energy.batteryInvert), gridInvert: Boolean(profile.energy.gridInvert), states };
}

/**
 * Applies every profile to the discovery context.
 *
 * @param {object[]} profiles compiled profiles (see loadProfiles)
 * @param {import('../discovery.js').DiscoveryContext} ctx
 * @returns {Promise<{energy: object|null, weatherStates: Record<string, string>, found: object[]}>}
 *   `found`: per profile with units: id, vendor, adapter, areas (its categories), number of units and devices
 */
export async function applyProfiles(profiles, ctx) {
  let energy = null;
  let weatherStates = {};
  const found = [];
  for (const profile of profiles) {
    const units = unitsOf(profile, ctx.byId);
    if (!units.length) {
      continue;
    }
    let devices = 0;
    for (const unit of units) {
      devices += await addDevices(profile, unit, ctx);
      devices += addSensors(profile, unit, ctx);
    }
    // the first PV system and weather station of the installation win
    energy ??= energyOf(profile, units[0], ctx.byId);
    if (!Object.keys(weatherStates).length && profile.weatherStates) {
      weatherStates = mapStates(units[0], profile.weatherStates, ctx.byId);
    }
    found.push({
      id: profile.id,
      vendor: profile.vendor,
      adapter: profile.adapter,
      areas: [...profile.categories],
      units: units.length,
      devices,
    });
  }
  return { energy, weatherStates, found };
}
