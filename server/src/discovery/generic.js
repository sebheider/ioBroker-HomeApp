/**
 * Adapter-independent discovery from the ioBroker standard roles and function enums
 * (@iobroker/type-detector): lights, sockets, blinds, thermostats, sensors and air conditioners of any
 * adapter that sets the roles, plus a local weather station recognised by its measurement roles.
 *
 * This is the first and main layer of the discovery (see discovery.js): only the datapoints of the composite
 * devices of integration profiles (lawn mower, PV system, heat pump …) are reserved before, the adapter
 * specific code (hue, homematic) only adds what is left afterwards.
 *
 * Names come from the channel object, else from the datapoint, without the technical parts adapters add
 * (see cleanName); "floor - room - device" names give the room, otherwise a room enum (applied in
 * discovery.js) or a room word in the name does.
 */
import ChannelDetector from '@iobroker/type-detector';
import { ENTERTAINMENT, HEATING_ACTUATOR, cleanName, deviceOf, iconFor, objectName, parentOf, parseFloorRoomName, slug } from './names.js';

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
/** Sensor kinds whose value is named after the kind when it belongs to another control ("Heizung" humidity). */
const KIND_NAMES = { humidity: 'names.humidity', lux: 'names.brightness', temperature: 'names.temperature' };
/** Detector types the discovery turns into devices. */
const ALLOWED_TYPES = ['light', 'dimmer', 'rgbSingle', 'socket', 'blind', 'thermostat', 'airCondition', ...Object.keys(SENSOR_TYPES)];

/**
 * Operating modes of an air conditioner (texts of the mode datapoint's `common.states`, normalised to lower
 * case without separators): catalog key of the label, icon and the setpoint field the mode uses.
 */
const AC_MODES = {
  auto: ['names.modeAuto', 'sparkles', 'targetAuto'],
  cool: ['names.modeCool', 'snowflake', 'targetCool'],
  cooling: ['names.modeCool', 'snowflake', 'targetCool'],
  heat: ['names.modeHeat', 'flame', 'targetHeat'],
  heating: ['names.modeHeat', 'flame', 'targetHeat'],
  dry: ['names.modeDry', 'droplets'],
  fan: ['names.modeFan', 'fan'],
  fanonly: ['names.modeFan', 'fan'],
};
/** Fan speeds of an air conditioner (normalised texts): catalog key of the label. */
const AC_FAN_SPEEDS = { auto: 'names.fanAuto', quiet: 'names.fanQuiet' };
const normalise = (text) =>
  String(text)
    .toLowerCase()
    .replace(/[^a-z]/g, '');

/**
 * Measurement roles of a local weather station (ioBroker role definitions) -> datapoint key of the weather
 * block. A channel counts as a station when it has a temperature and a wind or rain value (outdoor
 * measurements); channels with a weather icon or condition text are internet forecasts and are skipped.
 */
const STATION_ROLES = [
  [/^value\.temperature$/, 'temperature'],
  [/^value\.temperature\.(windchill|feelslike)$/, 'feelsLike'],
  [/^value\.temperature\.dewpoint$/, 'dewPoint'],
  [/^value\.humidity$/, 'humidity'],
  [/^value\.pressure$/, 'pressure'],
  [/^value\.speed\.wind$/, 'windSpeed'],
  [/^value\.speed\.wind\.gust$/, 'windGust'],
  [/^value\.rain\.today$/, 'rainToday'],
  [/^value\.rain\.hour$/, 'rainLastHour'],
  [/^value\.brightness$/, 'lux'],
];
const FORECAST_ROLES = /^(weather\.icon|weather\.state|weather\.title)/;

/**
 * The object list in the form the type detector expects. Legacy sources supply only state info
 * (`{name, role, …}` without `common`) and no channel objects; both are filled in.
 *
 * @param {Map<string, object>} objects full ioBroker objects or legacy state info (id -> common info)
 * @param {Map<string, object>} byId every state by id (see DiscoveryContext)
 * @returns {Record<string, object>} ioBroker objects by id
 */
function detectorObjectsOf(objects, byId) {
  const detectorObjects = Object.fromEntries(
    [...objects].map(([id, o]) => [
      id,
      o.common ? o : { _id: id, type: 'state', common: { ...o, read: o.read !== false, write: o.write === true } },
    ]),
  );
  for (const id of byId.keys()) {
    const parent = parentOf(id);
    if (!detectorObjects[parent]) {
      detectorObjects[parent] = { _id: parent, type: 'channel', common: {} };
    }
  }
  return detectorObjects;
}

/**
 * Air conditioner of an `airCondition` control: power, mode, setpoints, room temperature and fan speed, the
 * mode and fan choices from the `common.states` of their datapoints.
 *
 * @param {Record<string, string>} detected state name -> datapoint id
 * @param {Map<string, object>} byId every state by id (see DiscoveryContext)
 * @param {(key: string) => string} t catalog text in the language of the run
 * @returns {{type: string, states: Record<string, string>, options: object}} the air conditioner
 */
function airConditioner(detected, byId, t) {
  const states = {};
  const put = (field, id) => id && (states[field] = id);
  put('power', detected.POWER);
  put('mode', detected.MODE);
  put('current', detected.ACTUAL);
  put('target', detected.SET);
  put('targetHeat', detected.SET_HEATING);
  put('targetCool', detected.SET_COOLING);
  put('fan', detected.SPEED);
  const setpoint = byId.get(states.target || states.targetHeat || states.targetCool);
  const modes = Object.entries(byId.get(states.mode)?.states || {}).map(([value, text]) => {
    const [label, icon, target] = AC_MODES[normalise(text)] ?? [null, 'sparkles'];
    return { value, label: label ? t(label) : String(text), icon, ...(target && states[target] ? { target } : {}) };
  });
  const fanModes = Object.entries(byId.get(states.fan)?.states || {}).map(([value, text]) => {
    const label = AC_FAN_SPEEDS[normalise(text)];
    return { value, label: label ? t(label) : String(text) };
  });
  return {
    type: 'climate',
    states,
    options: { min: setpoint?.min ?? 16, max: setpoint?.max ?? 30, step: setpoint?.step ?? 0.5, modes, fanModes },
  };
}

/**
 * The datapoints of the first local weather station recognised by its measurement roles (see
 * STATION_ROLES); empty if there is none. A datapoint may be a sensor device and feed the weather block at
 * the same time, so devices found before do not block it.
 *
 * @param {Map<string, object>} byId
 * @returns {Record<string, string>} datapoint key of the weather block -> id
 */
function weatherStationByRoles(byId) {
  const channels = new Map();
  for (const [id, o] of byId) {
    const parent = parentOf(id);
    if (!channels.has(parent)) {
      channels.set(parent, []);
    }
    channels.get(parent).push(o);
  }
  for (const parent of [...channels.keys()].sort()) {
    const list = channels.get(parent);
    if (list.some((o) => FORECAST_ROLES.test(o.role ?? ''))) {
      continue;
    }
    const states = {};
    for (const o of list) {
      const key = STATION_ROLES.find(([re]) => re.test(o.role ?? ''))?.[1];
      if (key && !states[key]) {
        states[key] = o.id;
      }
    }
    if (states.temperature && (states.windSpeed || states.rainToday || states.rainLastHour)) {
      return states;
    }
  }
  return {};
}

/**
 * Device of a light, socket, blind, thermostat or air conditioner control.
 *
 * @param {string} type detector type
 * @param {Record<string, string>} detected state name -> datapoint id
 * @param {Map<string, object>} byId
 * @param {(key: string) => string} t catalog text in the language of the run
 * @returns {{type: string, states: Record<string, string>, options: object}|null}
 */
function controlDevice(type, detected, byId, t) {
  if (type === 'airCondition') {
    return airConditioner(detected, byId, t);
  }
  if (type === 'light') {
    return { type: 'light', states: { power: detected.SET }, options: {} };
  }
  if (type === 'dimmer' || type === 'rgbSingle') {
    const states = {};
    const options = {};
    if (detected.ON_SET || detected.ON) {
      states.power = detected.ON_SET || detected.ON;
    }
    const brightness = type === 'dimmer' ? detected.SET : detected.DIMMER || detected.BRIGHTNESS;
    if (brightness) {
      states.brightness = brightness;
      options.brightnessMax = byId.get(brightness)?.max ?? 100;
    }
    if (detected.RGB && byId.get(detected.RGB)?.type === 'string') {
      states.color = detected.RGB;
    }
    return { type: 'light', states, options };
  }
  if (type === 'socket') {
    const states = { power: detected.SET };
    if (detected.ELECTRIC_POWER) {
      states.consumption = detected.ELECTRIC_POWER;
    }
    return { type: 'switch', states, options: {} };
  }
  if (type === 'blind') {
    const o = byId.get(detected.SET);
    return { type: 'blind', states: { position: detected.SET }, options: { positionMin: o?.min ?? 0, positionMax: o?.max ?? 100 } };
  }
  if (type === 'thermostat') {
    const states = { target: detected.SET || detected.SET_HEATING || detected.SET_COOLING };
    if (detected.ACTUAL) {
      states.current = detected.ACTUAL;
    }
    if (detected.VALVE) {
      states.valve = detected.VALVE;
    }
    const o = byId.get(states.target);
    return { type: 'thermostat', states, options: { min: o?.min ?? 5, max: o?.max ?? 30, step: o?.step ?? 0.5 } };
  }
  return null;
}

/**
 * Datapoints that are no device of their own: Hue entertainment areas and Homematic heating relays.
 *
 * @param {string} id datapoint id
 * @param {{name: string, role?: string}} o state info of the datapoint
 * @returns {boolean} true if the datapoint is skipped
 */
function excluded(id, o) {
  return (
    (/^hue\./.test(id) && ENTERTAINMENT.test(o.name)) || (/^hm-rpc\./.test(id) && HEATING_ACTUATOR.test(o.name) && o.role === 'switch')
  );
}

/**
 * A control of a Hue room group: only lamps and plugs have a `reachable` state (groups are no devices of their own).
 *
 * @param {string} id datapoint id
 * @param {Map<string, object>} byId every state by id (see DiscoveryContext)
 * @returns {boolean} true for a datapoint of a Hue room group
 */
const hueGroup = (id, byId) => /^hue\.\d+\./.test(id) && !byId.has(`${parentOf(id)}.reachable`);

/**
 * Adds a device for every control of the standard roles whose datapoints no device took before.
 *
 * @param {import('../discovery.js').DiscoveryContext & {claimed: Set<string>, weatherClaimed?: boolean}} ctx
 *   `claimed`: datapoints of the devices found before (the composite devices of the integration profiles);
 *   `weatherClaimed`: a profile already provided the weather station (no search by roles)
 * @returns {{weatherStates: Record<string, string>}} the weather station found by its roles (empty if none)
 */
export function discoverGeneric({ objects, byId, rooms, add, claimed, locale, t, weatherClaimed = false }) {
  const detectorObjects = detectorObjectsOf(objects, byId);
  const keys = Object.keys(detectorObjects).sort();
  // datapoints taken in this run; the devices are added at the end, once their names are unique
  const taken = new Set(claimed);
  const usedIds = [...claimed];
  const detector = new ChannelDetector();
  /** @type {{device: object, roomKey: object, primary: string, kind?: string}[]} */
  const found = [];

  /**
   * Name and room key of the device a datapoint belongs to.
   *
   * @param {string} id datapoint id
   * @returns {{name: string, roomKey: object}} device name and room key
   */
  const placeOf = (id) => {
    const channel = detectorObjects[parentOf(id)];
    const raw = objectName(channel?.common?.name, locale) || byId.get(id)?.name || parentOf(id).split('.').pop();
    const { floor, room, device } = parseFloorRoomName(cleanName(raw, id));
    const name = device || id.split('.').pop();
    return { name, roomKey: room ? rooms.key(room, floor) : rooms.guess(name, floor) };
  };

  /**
   * Remembers a sensor for a datapoint nobody took yet; `of`: name of the control the value belongs to.
   *
   * @param {string|undefined} id datapoint id of the value (nothing happens without one)
   * @param {string} kind sensor kind (temperature, humidity, ...)
   * @param {string|null} [of] name of the control the value belongs to
   */
  const sensor = (id, kind, of = null) => {
    if (!id || taken.has(id)) {
      return;
    }
    const o = byId.get(id);
    const place = placeOf(id);
    const name = of && place.name === of && KIND_NAMES[kind] ? t(KIND_NAMES[kind]) : place.name;
    const options = { kind, ...(o?.unit ? { unit: o.unit } : {}) };
    found.push({
      device: { id: `auto_${slug(id)}`, type: 'sensor', name, states: { value: id }, options },
      roomKey: place.roomKey,
      primary: id,
      kind,
    });
    taken.add(id);
  };

  for (const id of [...byId.keys()].sort()) {
    if (taken.has(id) || excluded(id, byId.get(id))) {
      continue;
    }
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
        const own = detected[field] ? placeOf(detected[field]).name : null;
        sensor(detected[field], kind);
        // combined sensors report their second value in SECOND
        if (control.type === 'temperature') {
          sensor(detected.SECOND, 'humidity', own);
        }
        if (control.type === 'motion') {
          sensor(detected.SECOND, 'lux', own);
        }
        continue;
      }
      const device = controlDevice(control.type, detected, byId, t);
      const states = device?.states ?? {};
      const primary =
        states.target || states.targetHeat || states.position || states.brightness || states.mode || states.power || states.color;
      // only what can be operated is a device: a read-only control (e.g. the status channel of a blind
      // actuator next to its writable one) or a Hue room group is none
      const usable =
        primary &&
        byId.get(primary)?.write !== false &&
        !hueGroup(primary, byId) &&
        !Object.values(states).some((state) => taken.has(state));
      if (!usable) {
        if (control.type === 'thermostat') {
          sensor(detected.HUMIDITY, 'humidity');
        }
        continue;
      }
      const { name, roomKey } = placeOf(primary);
      const icon = (device.type === 'light' || device.type === 'switch') && iconFor(name);
      found.push({
        device: { id: `auto_${slug(primary)}`, type: device.type, name, states, options: device.options, ...(icon ? { icon } : {}) },
        roomKey,
        primary,
      });
      Object.values(states).forEach((state) => taken.add(state));
      if (control.type === 'thermostat') {
        sensor(detected.HUMIDITY, 'humidity', name);
      }
    }
  }

  // several channels of one physical device with the same name: sensors get their kind, controls their
  // channel number appended ("Schrank 3", "Schrank 4")
  const sameName = new Map();
  for (const entry of found) {
    const key = `${deviceOf(entry.primary)}|${entry.device.type}|${entry.device.name}`;
    sameName.set(key, [...(sameName.get(key) ?? []), entry]);
  }
  for (const entries of sameName.values()) {
    if (entries.length < 2) {
      continue;
    }
    for (const { device, primary, kind } of entries) {
      const suffix = kind && KIND_NAMES[kind] ? t(KIND_NAMES[kind]) : primary.split('.').slice(-2, -1)[0];
      device.name = `${device.name} ${suffix}`;
    }
  }
  for (const { device, roomKey } of found) {
    add(device, roomKey);
  }
  return { weatherStates: weatherClaimed ? {} : weatherStationByRoles(byId) };
}
