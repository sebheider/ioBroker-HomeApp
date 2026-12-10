/**
 * Integration profiles: declarative descriptions of how the datapoints of one ioBroker adapter map onto the
 * generic device types of the app (lawn mower, PV system, heat pump, air conditioner, weather station).
 *
 * Why profiles
 * ------------
 * The app itself is manufacturer independent: a device is a type plus a mapping of roles (state, battery,
 * power, mode …) to arbitrary ioBroker datapoints. Only the *automatic discovery* has to know where a
 * particular adapter keeps those datapoints. Instead of one code module per manufacturer, that knowledge is
 * data: one JSON file per adapter. A single interpreter (engine.js) applies every profile, so supporting
 * another manufacturer means writing a profile, not code.
 *
 * Where profiles come from
 * ------------------------
 *   - built-in: the JSON files in ./profiles (shipped with the adapter),
 *   - own profiles: `*.json` files in the folder `profiles` of the instance data directory
 *     (iobroker-data/homeapp.<n>/profiles). An own profile with the id of a built-in one replaces it;
 *     invalid files are reported and skipped.
 *
 * Profile format (all paths are relative to the base of a unit unless noted)
 * -------------------------------------------------------------------------
 *   id          unique id (letters, digits, - and _)
 *   categories  generic areas the profile provides: mower | pv | heatpump | climate | weatherStation
 *   vendor      manufacturer / product, shown to the user
 *   adapter     ioBroker adapter that provides the datapoints (shown to the user with its status)
 *   units       how the units of the adapter are found:
 *                 anchor  list of regular expressions; every state id matching one of them belongs to a unit
 *                 base    'parent' | 'device' (adapter.instance.device) | 'strip:<suffix>' – the base of the unit
 *                 accept  optional { basePattern, anyState }: keep a base if it matches basePattern or has one
 *                         of the anyState datapoints
 *                 first   only use the first unit (sorted by id)
 *   devices     device templates, applied to every unit (see engine.js for the fields)
 *   sensors     sensor templates (one sensor device per listed datapoint)
 *   energy      the `energy` section (PV system) of the first unit
 *   weatherStates the datapoint mapping of the weather block of the first unit
 *
 * Texts in profiles (device names, mode labels, rooms) are catalog keys of i18n/<lang>/server*.json; a
 * text that is no key is used as it is, so own profiles can name things directly.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

/** Generic areas a profile can provide, in the order the app lists them. */
export const CATEGORIES = Object.freeze(['mower', 'pv', 'heatpump', 'climate', 'weatherStation']);

/** Device types a device template may create. */
const DEVICE_TYPES = new Set(['mower', 'heatpump', 'climate', 'sensor', 'switch', 'light', 'thermostat', 'blind']);

/** Folder of the built-in profiles. */
export const BUILTIN_PROFILE_DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), 'profiles');

const isObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);
const isText = (value) => typeof value === 'string' && value.trim() !== '';

/**
 * Checks a profile and compiles its regular expressions.
 *
 * @param {unknown} raw parsed JSON
 * @returns {object} the profile with `units.anchor` as RegExp[] and `units.accept.basePattern` as RegExp
 * @throws {Error} with an English message naming the first problem
 */
export function compileProfile(raw) {
  if (!isObject(raw)) {
    throw new Error('a profile must be a JSON object');
  }
  const { id, categories, vendor, adapter, units } = raw;
  if (!isText(id) || !/^[A-Za-z0-9_-]+$/.test(id)) {
    throw new Error('"id" must consist of letters, digits, - and _');
  }
  if (!Array.isArray(categories) || !categories.length || !categories.every((c) => CATEGORIES.includes(c))) {
    throw new Error(`"categories" must list some of ${CATEGORIES.join(', ')}`);
  }
  if (!isText(vendor)) {
    throw new Error('"vendor" is missing');
  }
  if (!isText(adapter) || !/^[a-z0-9][a-z0-9_-]*$/.test(adapter)) {
    throw new Error('"adapter" must be the name of an ioBroker adapter');
  }
  if (!isObject(units) || !Array.isArray(units.anchor) || !units.anchor.length) {
    throw new Error('"units.anchor" must list regular expressions');
  }
  const base = units.base ?? 'parent';
  if (!(base === 'parent' || base === 'device' || (typeof base === 'string' && base.startsWith('strip:') && base.length > 6))) {
    throw new Error('"units.base" must be "parent", "device" or "strip:<suffix>"');
  }
  if (!raw.devices && !raw.sensors && !raw.energy && !raw.weatherStates) {
    throw new Error('the profile provides nothing (devices, sensors, energy or weatherStates)');
  }
  for (const [i, device] of (raw.devices ?? []).entries()) {
    if (!isObject(device) || !DEVICE_TYPES.has(device.type)) {
      throw new Error(`"devices[${i}].type" is not a known device type`);
    }
    if (!isText(device.id)) {
      throw new Error(`"devices[${i}].id" is missing`);
    }
    if (!isObject(device.states) || !Object.keys(device.states).length) {
      throw new Error(`"devices[${i}].states" is missing`);
    }
  }
  if (raw.sensors && (!isText(raw.sensors.id) || !Array.isArray(raw.sensors.list))) {
    throw new Error('"sensors" needs "id" and "list"');
  }
  if (raw.energy && !isObject(raw.energy.states)) {
    throw new Error('"energy.states" is missing');
  }
  if (raw.weatherStates && !isObject(raw.weatherStates)) {
    throw new Error('"weatherStates" must be an object');
  }

  const regex = (source, field) => {
    try {
      return new RegExp(source);
    } catch (err) {
      throw new Error(`"${field}" is no valid regular expression: ${err.message}`);
    }
  };
  return {
    ...raw,
    units: {
      ...units,
      base,
      anchor: units.anchor.map((source, i) => regex(source, `units.anchor[${i}]`)),
      accept: units.accept
        ? { ...units.accept, basePattern: units.accept.basePattern ? regex(units.accept.basePattern, 'units.accept.basePattern') : null }
        : null,
    },
  };
}

/**
 * Reads every `*.json` profile of a folder.
 *
 * @param {string} dir
 * @param {'builtin'|'own'} source
 * @returns {{profiles: object[], errors: {file: string, error: string}[]}}
 */
function readFolder(dir, source) {
  const profiles = [];
  const errors = [];
  if (!fs.existsSync(dir)) {
    return { profiles, errors };
  }
  for (const name of fs
    .readdirSync(dir)
    .filter((n) => n.endsWith('.json'))
    .sort()) {
    try {
      profiles.push({ ...compileProfile(JSON.parse(fs.readFileSync(path.join(dir, name), 'utf8'))), source, file: name });
    } catch (err) {
      errors.push({ file: name, error: err.message });
    }
  }
  return { profiles, errors };
}

/**
 * Loads the built-in profiles and the own profiles of the instance (own ones replace built-in ones with the
 * same id).
 *
 * @param {{ownDir?: string|null, builtinDir?: string}} [options]
 * @returns {{profiles: object[], errors: {file: string, error: string}[]}} `errors`: own files that were skipped
 * @throws {Error} if a built-in profile is invalid (a bug of the app)
 */
export function loadProfiles({ ownDir = null, builtinDir = BUILTIN_PROFILE_DIR } = {}) {
  const builtin = readFolder(builtinDir, 'builtin');
  if (builtin.errors.length) {
    throw new Error(`invalid built-in profile ${builtin.errors[0].file}: ${builtin.errors[0].error}`);
  }
  const own = ownDir ? readFolder(ownDir, 'own') : { profiles: [], errors: [] };
  const byId = new Map(builtin.profiles.map((p) => [p.id, p]));
  for (const p of own.profiles) {
    byId.set(p.id, p);
  }
  return { profiles: [...byId.values()], errors: own.errors };
}
