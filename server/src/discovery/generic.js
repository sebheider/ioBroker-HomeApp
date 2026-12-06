/**
 * Adapter-independent controls from ioBroker roles and function enums.
 * Adapter-specific mappings remain intact; only unclaimed controls are added.
 */
import ChannelDetector from '@iobroker/type-detector';
import { guessRoom, objectName, parentOf, slug } from './names.js';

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
const ALLOWED_TYPES = ['light', 'dimmer', 'rgbSingle', 'socket', 'blind', 'thermostat', ...Object.keys(SENSOR_TYPES)];

export function discoverGeneric({ objects, byId, rooms, add, devices }) {
  const detectorObjects = Object.fromEntries([...objects].map(([id, o]) => [
    id,
    o.common ? o : { _id: id, type: 'state', common: { ...o, read: o.read !== false, write: o.write === true } },
  ]));
  // Older sources supplied only states, without their channel objects.
  for (const id of byId.keys()) {
    const parent = parentOf(id);
    if (!detectorObjects[parent]) detectorObjects[parent] = { _id: parent, type: 'channel', common: {} };
  }
  const keys = Object.keys(detectorObjects).sort();
  const usedIds = [...new Set(devices.flatMap((d) => Object.values(d.states)))];
  const claimed = new Set(usedIds);
  const detector = new ChannelDetector();
  const sensor = (id, kind, name) => {
    if (!id || claimed.has(id)) return;
    const o = byId.get(id);
    add({
      id: `auto_${slug(id)}`,
      type: 'sensor',
      name: name || o?.name || id.split('.').pop(),
      states: { value: id },
      options: { kind, ...(o?.unit ? { unit: o.unit } : {}) },
    }, rooms.key(guessRoom(name || o?.name || ''), null));
    claimed.add(id);
  };
  for (const id of [...byId.keys()].sort()) {
    if (claimed.has(id)) continue;
    // Preserve exclusions of the legacy adapter rules.
    if (/^hue\./.test(id) && /entertainment/i.test(byId.get(id).name)) continue;
    if (/^hm-rpc\./.test(id) && /heizaktor|heizung/i.test(byId.get(id).name) && byId.get(id).role === 'switch') continue;
    const controls = detector.detect({
      objects: detectorObjects, id, allowedTypes: ALLOWED_TYPES,
      detectOnlyChannel: true, _keysOptional: keys, _keysOptionalSorted: true, _usedIdsOptional: usedIds,
    }) || [];
    for (const control of controls) {
      const detected = Object.fromEntries(control.states.filter((s) => s.id).map((s) => [s.name, s.id]));
      const states = {};
      let type;
      let options = {};
      if (SENSOR_TYPES[control.type]) {
        const [field, kind] = SENSOR_TYPES[control.type];
        sensor(detected[field], kind);
        if (control.type === 'temperature') sensor(detected.SECOND, 'humidity');
        if (control.type === 'motion') sensor(detected.SECOND, 'lux');
        continue;
      }
      if (['light', 'dimmer', 'rgbSingle'].includes(control.type)) {
        type = 'light';
        if (control.type === 'light') states.power = detected.SET;
        else {
          if (detected.ON_SET || detected.ON) states.power = detected.ON_SET || detected.ON;
          const brightness = control.type === 'dimmer' ? detected.SET : detected.DIMMER || detected.BRIGHTNESS;
          if (brightness) {
            states.brightness = brightness;
            options.brightnessMax = byId.get(brightness)?.max ?? 100;
          }
          if (detected.RGB && byId.get(detected.RGB)?.type === 'string') states.color = detected.RGB;
        }
      } else if (control.type === 'socket') {
        type = 'switch';
        states.power = detected.SET;
        if (detected.ELECTRIC_POWER) states.consumption = detected.ELECTRIC_POWER;
      } else if (control.type === 'blind') {
        type = 'blind';
        states.position = detected.SET;
        const o = byId.get(detected.SET);
        options = { positionMin: o?.min ?? 0, positionMax: o?.max ?? 100 };
      } else if (control.type === 'thermostat') {
        type = 'thermostat';
        states.target = detected.SET || detected.SET_HEATING || detected.SET_COOLING;
        if (detected.ACTUAL) states.current = detected.ACTUAL;
        if (detected.VALVE) states.valve = detected.VALVE;
        const o = byId.get(states.target);
        options = { min: o?.min ?? 5, max: o?.max ?? 30, step: o?.step ?? 0.5 };
        sensor(detected.HUMIDITY, 'humidity');
      }
      if (!type || !Object.values(states).some(Boolean)) continue;
      const primary = states.target || states.position || states.brightness || states.power || states.color;
      if (claimed.has(primary)) continue;
      const channel = detectorObjects[parentOf(primary)];
      const name = objectName(channel?.common?.name) || byId.get(primary)?.name || parentOf(primary).split('.').pop();
      add({ id: `auto_${slug(primary)}`, type, name, states, options }, rooms.key(guessRoom(name), null));
      Object.values(states).forEach((state) => claimed.add(state));
    }
  }
}
