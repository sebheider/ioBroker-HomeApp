/**
 * Homematic / HomematicIP (adapter `hm-rpc`): thermostats, blinds, switches, dimmers and sensors whose
 * datapoints the ioBroker standard roles do not describe well enough for the type detector (discovery.js runs
 * it first; datapoints it took are skipped here). Rooms and floors come from the naming convention
 * "EG - Küche - Rollade" (see parseFloorRoomName), otherwise from the device name.
 */
import { HEATING_ACTUATOR, deviceOf, iconFor, parentOf, parseFloorRoomName, slug } from './names.js';

/**
 * Adds the devices.
 *
 * @param {import('../discovery.js').DiscoveryContext} ctx
 */
export function discoverHomematic({ all, byId, rooms, add, matching, t }) {
  /**
   * Room of a Homematic device: from its name, otherwise `fallbackKey` (catalog key) or a guess.
   *
   * @param {{floor: string|null, room: string|null, device: string}} hm parsed device name (see parseFloorRoomName)
   * @param {string} [fallbackKey] catalog key of the room used when the name has none
   * @returns {{room: string, floor: string|null}} room key (see RoomBook#key)
   */
  const hmRoom = (hm, fallbackKey) => {
    if (hm.room) {
      return rooms.key(hm.room, hm.floor);
    }
    return fallbackKey ? rooms.key(t(fallbackKey), hm.floor) : rooms.guess(hm.device, hm.floor);
  };
  /**
   * Humidity sensor for a channel `base` that has a HUMIDITY datapoint.
   *
   * @param {string} base channel id
   * @param {{room: string, floor: string|null}} roomKey room key of the device (see RoomBook#key)
   */
  const addHumidity = (base, roomKey) => {
    if (!byId.has(`${base}.HUMIDITY`)) {
      return;
    }
    add(
      {
        id: `hm_${slug(base)}_hum`,
        type: 'sensor',
        name: t('names.humidity'),
        states: { value: `${base}.HUMIDITY` },
        options: { kind: 'humidity' },
      },
      roomKey,
    );
  };

  // Radiator thermostats: SET_POINT_TEMPERATURE + ACTUAL_TEMPERATURE (+ humidity)
  for (const o of matching(/^hm-rpc\.\d+\.[^.]+\.\d+\.SET_POINT_TEMPERATURE$/)) {
    const base = parentOf(o.id);
    const roomKey = hmRoom(parseFloorRoomName(o.name));
    const states = { target: o.id };
    if (byId.has(`${base}.ACTUAL_TEMPERATURE`)) {
      states.current = `${base}.ACTUAL_TEMPERATURE`;
    }
    add(
      {
        id: `hm_${slug(base)}`,
        type: 'thermostat',
        name: t('names.heating'),
        states,
        options: { min: o.min ?? 5, max: o.max ?? 30, step: 0.5 },
      },
      roomKey,
    );
    addHumidity(base, roomKey);
  }

  // Blinds: HmIP shutter actuators are controlled via channel 4, channel 3 is the read-only transmitter
  for (const o of matching(/^hm-rpc\.\d+\.[^.]+\.4\.LEVEL$/, (x) => x.write)) {
    const sibling = byId.get(o.id.replace(/\.4\.LEVEL$/, '.3.LEVEL'));
    if (!sibling || sibling.role !== 'level.blind') {
      continue;
    }
    const hm = parseFloorRoomName(o.name);
    add(
      { id: `hm_${slug(parentOf(o.id))}`, type: 'blind', name: hm.device || t('names.blind'), states: { position: o.id }, options: {} },
      hmRoom(hm),
    );
  }

  // Switch actuators: role "switch" STATE datapoints (heating actuator relays are left out). What they switch
  // is unknown – a function enum "light" makes the type detector take them as lights before this runs.
  const isSwitch = (x) => /\.\d+\.STATE$/.test(x.id) && x.role === 'switch';
  // switch channels per device, counted once instead of scanning all objects for every switch
  const switchesPerDevice = new Map();
  for (const x of all) {
    if (isSwitch(x)) {
      switchesPerDevice.set(deviceOf(x.id), (switchesPerDevice.get(deviceOf(x.id)) || 0) + 1);
    }
  }
  for (const o of matching(/^hm-rpc\.\d+\.[^.]+\.\d+\.STATE$/, (x) => x.role === 'switch' && x.write)) {
    const hm = parseFloorRoomName(o.name);
    if (HEATING_ACTUATOR.test(hm.device)) {
      continue;
    }
    const channel = o.id.split('.').slice(-2, -1)[0];
    // actuators with several switch channels get the channel number appended to the name
    const sameDevice = switchesPerDevice.get(deviceOf(o.id)) || 0;
    add(
      {
        id: `hm_${slug(parentOf(o.id))}`,
        type: 'switch',
        name: sameDevice > 1 ? `${hm.device} ${channel}` : hm.device,
        states: { power: o.id },
        options: {},
        ...(iconFor(hm.device) ? { icon: iconFor(hm.device) } : {}),
      },
      hmRoom(hm),
    );
  }

  // Dimmer actuators (e.g. standing lamp): the level doubles as on/off
  for (const o of matching(/^hm-rpc\.\d+\.[^.]+\.1\.LEVEL$/, (x) => x.role === 'level.dimmer' && x.write)) {
    const hm = parseFloorRoomName(o.name);
    add(
      {
        id: `hm_${slug(parentOf(o.id))}`,
        type: 'light',
        name: hm.device,
        states: { brightness: o.id },
        options: { brightnessMax: o.max ?? 1 },
        icon: iconFor(hm.device) ?? 'light',
      },
      hmRoom(hm),
    );
  }

  // Brightness sensors (usually outdoors) and stand-alone temperature sensors
  for (const o of matching(/^hm-rpc\.\d+\.[^.]+\.1\.AVERAGE_ILLUMINATION$/)) {
    const sensor = {
      id: `hm_${slug(parentOf(o.id))}_lux`,
      type: 'sensor',
      name: t('names.brightness'),
      states: { value: o.id },
      options: { kind: 'lux' },
    };
    add(sensor, hmRoom(parseFloorRoomName(o.name), 'names.outdoor'));
  }
  for (const o of matching(/^hm-rpc\.\d+\.[^.]+\.1\.TEMPERATURE$/, (x) => x.role === 'value.temperature')) {
    const base = parentOf(o.id);
    const roomKey = rooms.named('names.otherRoom');
    add(
      {
        id: `hm_${slug(base)}_temp`,
        type: 'sensor',
        name: t('names.temperature'),
        states: { value: o.id },
        options: { kind: 'temperature' },
      },
      roomKey,
    );
    addHumidity(base, roomKey);
  }
}
