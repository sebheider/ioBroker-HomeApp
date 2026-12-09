/**
 * Adapter-independent discovery from the ioBroker standard roles and function enums
 * (@iobroker/type-detector): lights, sockets, blinds, thermostats, sensors and air conditioners of any
 * adapter that sets the roles, plus a local weather station recognised by its measurement roles.
 * Adapter-specific mappings (hue, homematic, integration profiles) run first; only datapoints none of them
 * claimed are added here. Rooms are guessed from the names unless a room enum names them (see discovery.js).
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
    if (!detectorObjects[parent]) detectorObjects[parent] = { _id: parent, type: 'channel', common: {} };
  }
  return detectorObjects;
}

/**
 * Air conditioner of an `airCondition` control: power, mode, setpoints, room temperature and fan speed, the
 * mode and fan choices from the `common.states` of their datapoints.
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
 * @param {Map<string, object>} byId
 * @returns {Record<string, string>} datapoint key of the weather block -> id
 */
function weatherStationByRoles(byId) {
  const channels = new Map();
  for (const [id, o] of byId) {
    const parent = parentOf(id);
    if (!channels.has(parent)) channels.set(parent, []);
    channels.get(parent).push(o);
  }
  for (const parent of [...channels.keys()].sort()) {
    const list = channels.get(parent);
    if (list.some((o) => FORECAST_ROLES.test(o.role ?? ''))) continue;
    const states = {};
    for (const o of list) {
      const key = STATION_ROLES.find(([re]) => re.test(o.role ?? ''))?.[1];
      if (key && !states[key]) states[key] = o.id;
    }
    if (states.temperature && (states.windSpeed || states.rainToday || states.rainLastHour)) return states;
  }
  return {};
}

/**
 * Device of a light, socket, blind, thermostat or air conditioner control.
 * @param {string} type detector type
 * @param {Record<string, string>} detected state name -> datapoint id
 * @param {Map<string, object>} byId
 * @param {(key: string) => string} t catalog text in the language of the run
 * @returns {{type: string, states: Record<string, string>, options: object}|null}
 */
function controlDevice(type, detected, byId, t) {
  if (type === 'airCondition') return airConditioner(detected, byId, t);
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
  return (
    (/^hue\./.test(id) && ENTERTAINMENT.test(o.name)) || (/^hm-rpc\./.test(id) && HEATING_ACTUATOR.test(o.name) && o.role === 'switch')
  );
}

/**
 * Adds the controls of every datapoint that is not claimed yet.
 * @param {import('../discovery.js').DiscoveryContext & {devices: object[], weatherClaimed?: boolean}} ctx
 *   `devices`: the devices found by the adapter-specific modules (their datapoints are claimed);
 *   `weatherClaimed`: a profile already provided the weather station (no search by roles)
 * @returns {{weatherStates: Record<string, string>}} the weather station found by its roles (empty if none)
 */
export function discoverGeneric({ objects, byId, rooms, add, devices, locale, t, weatherClaimed = false }) {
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
    add(
      { id: `auto_${slug(id)}`, type: 'sensor', name, states: { value: id }, options: { kind, ...(o?.unit ? { unit: o.unit } : {}) } },
      rooms.guess(o?.name || ''),
    );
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
      const device = controlDevice(control.type, detected, byId, t);
      if (!device || !Object.values(device.states).some(Boolean)) continue;
      const { states } = device;
      const primary =
        states.target || states.targetHeat || states.position || states.brightness || states.mode || states.power || states.color;
      if (claimed.has(primary)) continue;
      const channel = detectorObjects[parentOf(primary)];
      const name = objectName(channel?.common?.name, locale) || byId.get(primary)?.name || parentOf(primary).split('.').pop();
      add({ id: `auto_${slug(primary)}`, type: device.type, name, states, options: device.options }, rooms.guess(name));
      Object.values(states).forEach((state) => claimed.add(state));
    }
  }
  return { weatherStates: weatherClaimed ? {} : weatherStationByRoles(byId) };
}
