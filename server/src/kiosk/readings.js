/**
 * Readings of the kiosk agents: the local datapoints `homeapp.kiosk.<agent>.<key>`, their types, names and
 * ranges, and the cleaning of the live frames of the presence radar.
 *
 * The hub (hub.js) turns every reported reading into such a datapoint; the names of the datapoints are
 * localized texts (datapoint search of the settings page), the values are cleaned with {@link cleanValue}.
 */
import { clampNumber } from '../util/number.js';

/** Id prefix of the local kiosk datapoints. */
export const KIOSK_PREFIX = 'homeapp.kiosk.';

/**
 * True for the local kiosk datapoints (they never go to ioBroker).
 *
 * @param {unknown} id
 */
export const isKioskId = (id) => typeof id === 'string' && id.startsWith(KIOSK_PREFIX);

/**
 * Readings an agent may report: key -> datapoint description. `label` is the catalog key of the name of
 * the reading, `unit` its unit ('' for none), `role` the ioBroker role of the datapoint.
 *
 * @type {Record<string, {type: 'boolean'|'number', label: string, unit: string, role: string}>}
 */
export const KIOSK_VALUES = {
  presence: { type: 'boolean', label: 'kiosk.readingPresence', unit: '', role: 'sensor.presence' },
  moving: { type: 'boolean', label: 'kiosk.readingMoving', unit: '', role: 'sensor.motion' },
  still: { type: 'boolean', label: 'kiosk.readingStill', unit: '', role: 'sensor.presence' },
  distance: { type: 'number', label: 'kiosk.readingDistance', unit: 'cm', role: 'value.distance' },
  lux: { type: 'number', label: 'names.brightness', unit: 'lx', role: 'value.brightness' },
  co2: { type: 'number', label: 'names.co2', unit: 'ppm', role: 'value.co2' },
  temperature: { type: 'number', label: 'names.temperature', unit: '°C', role: 'value.temperature' },
  humidity: { type: 'number', label: 'names.humidity', unit: '%', role: 'value.humidity' },
  screen: { type: 'boolean', label: 'kiosk.readingScreen', unit: '', role: 'indicator' },
  wake: { type: 'boolean', label: 'kiosk.readingWake', unit: '', role: 'indicator' },
  brightness: { type: 'number', label: 'kiosk.readingScreenBrightness', unit: '%', role: 'level.brightness' },
  online: { type: 'boolean', label: 'kiosk.readingOnline', unit: '', role: 'indicator.reachable' },
};

/** Valid range of the numeric readings; values outside are dropped as measurement errors. */
const RANGES = {
  distance: [0, 10000],
  lux: [0, 200000],
  co2: [0, 40000],
  temperature: [-40, 125],
  humidity: [0, 100],
  brightness: [0, 100],
};

/** Live radar frames: engineering (energy per distance gate), basic (targets only), pin (OUT pin: presence only), none (no data). */
const RADAR_MODES = ['engineering', 'basic', 'pin', 'none'];
/** Most distance gates of a radar frame (the LD2410 has 9). */
const MAX_GATES = 16;
/** Farthest distance of a radar target (cm). */
const MAX_DISTANCE_CM = 10000;
const MAX_ERROR_LENGTH = 200;
/** Longest agent id (see {@link agentId}). */
export const MAX_AGENT_ID_LENGTH = 32;
const AGENT_ID = new RegExp(`^[a-z0-9][a-z0-9_-]{0,${MAX_AGENT_ID_LENGTH - 1}}$`);

/**
 * Valid agent id ("flur", "kueche-2"): lower case letters, digits, - and _, starting with a letter or digit.
 *
 * @param {unknown} v reported id (upper case is folded)
 * @returns {string|null}
 */
export const agentId = (v) => {
  const s = String(v ?? '')
    .trim()
    .toLowerCase();
  return AGENT_ID.test(s) ? s : null;
};

/**
 * Cleans a live frame of a presence radar (see kiosk-agent `radar_payload`).
 *
 * @param {unknown} r frame as sent by the agent
 * @returns {{mode: string, presence: boolean|null, moving: {distance: number, energy: number}|null,
 *   still: {distance: number, energy: number}|null, gates: {moving: number[], still: number[]}|null,
 *   gateCm: number, error: string|null}} distances in cm, energies 0–100
 */
export function cleanRadar(r) {
  const src = r && typeof r === 'object' ? r : {};
  const int = (v, min, max) => Math.round(clampNumber(v, min, max, min));
  const target = (t) =>
    t && typeof t === 'object' && Number.isFinite(Number(t.distance))
      ? { distance: int(t.distance, 0, MAX_DISTANCE_CM), energy: int(t.energy, 0, 100) }
      : null;
  const energies = (list) => (Array.isArray(list) ? list.slice(0, MAX_GATES).map((v) => int(v, 0, 100)) : []);
  const gates =
    src.gates && typeof src.gates === 'object' ? { moving: energies(src.gates.moving), still: energies(src.gates.still) } : null;
  return {
    mode: RADAR_MODES.includes(src.mode) ? src.mode : 'none',
    presence: typeof src.presence === 'boolean' ? src.presence : null,
    moving: target(src.moving),
    still: target(src.still),
    gates: gates && (gates.moving.length || gates.still.length) ? gates : null,
    gateCm: Math.round(clampNumber(src.gateCm, 10, 200, 75)),
    error: src.error ? String(src.error).slice(0, MAX_ERROR_LENGTH) : null,
  };
}

/**
 * Value of one reading in its type and range. Booleans may also arrive as 1 / 0, numbers as numeric text;
 * numbers are rounded to one decimal place.
 *
 * @param {string} key key of {@link KIOSK_VALUES}
 * @param {unknown} v reported value
 * @returns {boolean|number|undefined} undefined if the value is invalid
 */
export function cleanValue(key, v) {
  if (v === null || v === undefined) {
    return undefined;
  }
  if (KIOSK_VALUES[key].type === 'boolean') {
    return typeof v === 'boolean' ? v : v === 1 || v === 0 ? v === 1 : undefined;
  }
  const n = Number(v);
  if (typeof v === 'boolean' || !Number.isFinite(n)) {
    return undefined;
  }
  const [min, max] = RANGES[key];
  if (n < min || n > max) {
    return undefined;
  }
  return Math.round(n * 10) / 10;
}
