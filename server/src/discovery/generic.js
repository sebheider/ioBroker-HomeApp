/**
 * Adapter-independent controls from ioBroker roles and function enums (@iobroker/type-detector).
 * Adapter-specific mappings remain intact; only datapoints no other module claimed are added. Rooms are
 * guessed from the names unless a room enum names them (see discovery.js).
 */
import ChannelDetector from '@iobroker/type-detector';
import { ENTERTAINMENT, HEATING_ACTUATOR, objectName, parentOf, slug } from './names.js';

/** Sensor controls of the type detector: detector type -> [state name of the value, sensor kind]. */
const SENSOR_TYPES = {
  temperature: ['ACTUAL', 'temperature'],
  humidity: ['ACTUAL', 'humidity'],
  illuminance: ['ACTUAL', 'lux'],
  pressure: ['PRESSURE', 'pressure'],
  motion: ['ACTUAL', 'motion'],
  door: ['ACTUAL', 'door'],
  window: ['ACTUAL', 'window'],
  fireAlarm: ['ACTUAL', 'smoke'],
  floodAlarm: ['ACTUAL', 'water'],
};
/** Detector types the discovery turns into devices. */
const ALLOWED_TYPES = ['light', 'dimmer', 'rgbSingle', 'socket', 'blind', 'thermostat', ...Object.keys(SENSOR_TYPES)];

/**
 * The object list in the form the type detector expects. Legacy sources supply only state info
 * (`{name, role, …}` without `common`) and no channel objects; both are filled in.
 */
function detectorObjectsOf(objects, byId) {
  const detectorObjects = Object.fromEntries(
    [...objects].map(([id, o]) => [id, o.common ? o : { _id: id, type: 'state', common: { ...o, read: o.read !== false, write: o.write === true } }]),
  );
  for (const id of byId.keys()) {
    const parent = parentOf(id);
    if (!detectorObjects[parent]) detectorObjects[parent] = { _id: parent, type: 'channel', common: {} };
  }
  return detectorObjects;
}

/**
 * Device of a light, socket, blind or thermostat control.
 * @param {string} type detector type
 * @param {Record<string, string>} detected state name -> datapoint id
 * @param {Map<string, object>} byId
 * @returns {{type: string, states: Record<string, string>, options: object}|null}
 */
function controlDevice(type, detected, byId) {
  if (type === 'light') return { type: 'light', states: { power: detected.SET }, options: {} };
  if (type === 'dimmer' || type === 'rgbSingle') {
    const states = {};
    const options = {};
    if (detected.ON_SET || detected.ON) states.power = detected.ON_SET || detected.ON;
    const brightness = type === 'dimmer' ? detected.SET : detected.DIMMER || detected.BRIGHTNESS;
    if (brightness) {
      states.brightness = brightness;
      options.brightnessMax = byId.get(brightness)?.max ?? 100;
    }
    if (detected.RGB && byId.get(detected.RGB)?.type === 'string') states.color = detected.RGB;
    return { type: 'light', states, options };
  }
  if (type === 'socket') {
    const states = { power: detected.SET };
    if (detected.ELECTRIC_POWER) states.consumption = detected.ELECTRIC_POWER;
    return { type: 'switch', states, options: {} };
  }
  if (type === 'blind') {
    const o = byId.get(detected.SET);
    return { type: 'blind', states: { position: detected.SET }, options: { positionMin: o?.min ?? 0, positionMax: o?.max ?? 100 } };
  }
  if (type === 'thermostat') {
    const states = { target: detected.SET || detected.SET_HEATING || detected.SET_COOLING };
    if (detected.ACTUAL) states.current = detected.ACTUAL;
    if (detected.VALVE) states.valve = detected.VALVE;
    const o = byId.get(states.target);
    return { type: 'thermostat', states, options: { min: o?.min ?? 5, max: o?.max ?? 30, step: o?.step ?? 0.5 } };
  }
  return null;
}

/** Datapoints the legacy adapter rules deliberately skipped (entertainment areas, heating relays). */
function excluded(id, o) {
  return (/^hue\./.test(id) && ENTERTAINMENT.test(o.name)) || (/^hm-rpc\./.test(id) && HEATING_ACTUATOR.test(o.name) && o.role === 'switch');
}

/**
 * Adds the controls of every datapoint that is not claimed yet.
 * @param {import('../discovery.js').DiscoveryContext & {devices: object[]}} ctx `devices`: the devices found
 *   by the adapter-specific modules (their datapoints are claimed)
 */
export function discoverGeneric({ objects, byId, rooms, add, devices, locale }) {
  const detectorObjects = detectorObjectsOf(objects, byId);
  const keys = Object.keys(detectorObjects).sort();
  const usedIds = [...new Set(devices.flatMap((d) => Object.values(d.states)))];
  const claimed = new Set(usedIds);
  const detector = new ChannelDetector();

  /** Adds a sensor for an unclaimed datapoint. */
  const sensor = (id, kind) => {
    if (!id || claimed.has(id)) return;
    const o = byId.get(id);
    const name = o?.name || id.split('.').pop();
    add({ id: `auto_${slug(id)}`, type: 'sensor', name, states: { value: id }, options: { kind, ...(o?.unit ? { unit: o.unit } : {}) } }, rooms.guess(o?.name || ''));
    claimed.add(id);
  };

  for (const id of [...byId.keys()].sort()) {
    if (claimed.has(id) || excluded(id, byId.get(id))) continue;
    const controls =
      detector.detect({
        objects: detectorObjects,
        id,
        allowedTypes: ALLOWED_TYPES,
        detectOnlyChannel: true,
        _keysOptional: keys,
        _keysOptionalSorted: true,
        _usedIdsOptional: usedIds,
      }) || [];
    for (const control of controls) {
      const detected = Object.fromEntries(control.states.filter((s) => s.id).map((s) => [s.name, s.id]));
      if (SENSOR_TYPES[control.type]) {
        const [field, kind] = SENSOR_TYPES[control.type];
        sensor(detected[field], kind);
        // combined sensors report their second value in SECOND
        if (control.type === 'temperature') sensor(detected.SECOND, 'humidity');
        if (control.type === 'motion') sensor(detected.SECOND, 'lux');
        continue;
      }
      if (control.type === 'thermostat') sensor(detected.HUMIDITY, 'humidity');
      const device = controlDevice(control.type, detected, byId);
      if (!device || !Object.values(device.states).some(Boolean)) continue;
      const { states } = device;
      const primary = states.target || states.position || states.brightness || states.power || states.color;
      if (claimed.has(primary)) continue;
      const channel = detectorObjects[parentOf(primary)];
      const name = objectName(channel?.common?.name, locale) || byId.get(primary)?.name || parentOf(primary).split('.').pop();
      add({ id: `auto_${slug(primary)}`, type: device.type, name, states, options: device.options }, rooms.guess(name));
      Object.values(states).forEach((state) => claimed.add(state));
    }
  }
}
