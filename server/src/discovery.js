/**
 * Automatic device discovery.
 *
 * Scans the object list of an ioBroker installation and proposes ready-to-use devices (lights,
 * thermostats, blinds, sensors, air conditioners, heat pumps, lawn mowers, the PV system and the weather
 * station) together with rooms and scenes. All data comes from ioBroker: an area only appears once an
 * ioBroker adapter provides its datapoints.
 *
 * ioBroker roles and enum.functions.* are detected with `@iobroker/type-detector`;
 * enum.rooms.* takes precedence over room guesses.
 *
 * Order (a datapoint belongs to one device only; a device whose datapoints were taken before is dropped):
 *   1. integration profiles (integrations/) reserve their composite devices: one declarative JSON file per
 *      adapter maps its datapoints onto a lawn mower, PV system, heat pump, air conditioner or weather
 *      station – things the type detector cannot recognise as a whole and would only find in pieces
 *      (single sensors, a setpoint as thermostat). Built-in profiles plus the user's own ones.
 *   2. the ioBroker standard roles and function enums (discovery/generic.js, `@iobroker/type-detector`) decide
 *      everything else for every adapter: lights, sockets, blinds, thermostats, sensors, air conditioners and
 *      a weather station.
 *   3. adapter-specific code only adds what the roles do not describe: the scene buttons of Hue room groups
 *      and Hue / Homematic devices without suitable roles (discovery/hue.js, discovery/homematic.js).
 *
 * The result is only a *proposal*: the settings page (POST /api/discovery, routes/core.js) lets the user
 * review and merge it into the configuration by id. Nothing in here writes to ioBroker.
 *
 * Language: names the discovery invents (rooms like "Other", devices like "Heating", the scene "All lights
 * off", mode labels) are worded in one language per run – the server language unless the caller asks for
 * another one – because they are stored in the configuration. Object names of the installation are user
 * data; translated names (`{de, en}`) are picked in the same language.
 *
 * discovery/names.js holds the shared naming and room helpers.
 */
import { getServerLocale, translate } from './i18n/index.js';
import { escapeRegExp } from './util/text.js';
import { discoverHomematic } from './discovery/homematic.js';
import { discoverHue } from './discovery/hue.js';
import { enumRoomLookup, objectName, RoomBook } from './discovery/names.js';
import { discoverGeneric } from './discovery/generic.js';
import { applyProfiles, loadProfiles } from './integrations/index.js';

/** The built-in profiles, for callers that do not pass the profiles of an instance (loaded on first use). */
let builtinProfiles = null;
const defaultProfiles = () => (builtinProfiles ??= loadProfiles().profiles);

/** Order of the device types in the result (rooms first, then this order, then the name). */
const TYPE_ORDER = { light: 0, switch: 1, thermostat: 2, climate: 3, heatpump: 4, blind: 5, sensor: 6, mower: 7 };

/**
 * Shared state of one discovery run, handed to every adapter module.
 *
 * @typedef {object} DiscoveryContext
 * @property {object[]} all every state as `{id, name, role, type, …common}`
 * @property {Map<string, object>} byId the same, by id
 * @property {Map<string, object>} objects the full object list (channels, devices, enums)
 * @property {RoomBook} rooms rooms collected so far
 * @property {(device: object, roomKey: object) => boolean} add adds a device unless one of its datapoints
 *   belongs to a device already (then false); its room is resolved at the end
 * @property {(re: RegExp, pred?: (o: object) => boolean) => object[]} matching states whose id matches `re`
 * @property {(id: string) => Promise<unknown>} read current value of a state
 * @property {object[]} scenes scenes collected so far
 * @property {(key: string, values?: object) => string} t catalog text in the language of the run
 * @property {string} locale language of the run
 */

/**
 * The scene "all lights off" built from every discovered light; null without lights. Sockets and switch
 * actuators stay out – what they switch is unknown (a function enum "light" makes them lights).
 *
 * @param {Array<{type: string, states: Record<string, string>}>} devices the discovered devices
 * @param {(key: string, values?: object) => string} t catalog text in the language of the run
 * @returns {object|null} the scene, null without lights
 */
function allLightsOffScene(devices, t) {
  const lights = devices.filter((d) => d.type === 'light' && (d.states.power || d.states.brightness));
  if (!lights.length) {
    return null;
  }
  return {
    id: 'alle_lichter_aus',
    name: t('discovery.allLightsOff'),
    icon: 'power',
    actions: lights.map((d) => ({ state: d.states.power || d.states.brightness, value: d.states.power ? false : 0 })),
  };
}

/**
 * Runs the discovery.
 *
 * @param {Map<string, object>} objects full ioBroker objects or legacy state info (id -> common info)
 * @param {(id: string) => Promise<unknown>} read reads the current value of a state (used for names)
 * @param {{locale?: string, profiles?: object[]}} [opts] `locale`: language of the invented names (default: the
 *   server language); `profiles`: integration profiles to apply (default: the built-in ones)
 * @returns {Promise<{rooms: object[], devices: object[], energy: object|null, scenes: object[],
 *   weather: {states: object}|null, integrations: object[]}>} `integrations`: the profiles that found units
 *   (id, vendor, adapter, categories, number of units and devices)
 */
export async function discover(objects, read, { locale = getServerLocale(), profiles = defaultProfiles() } = {}) {
  const t = (key, values) => translate(locale, key, values);
  const byId = new Map(
    [...objects]
      .filter(([, o]) => !o.common || o.type === 'state')
      .map(([id, o]) => {
        const c = o.common || o;
        return [id, { ...c, id, name: objectName(c.name, locale) }];
      }),
  );
  const all = [...byId.values()];
  const explicitRoom = enumRoomLookup(objects, locale);
  const rooms = new RoomBook(t);
  const devices = [];
  const scenes = [];
  /** Datapoints that belong to a device already. */
  const claimed = new Set();

  /** @type {DiscoveryContext} */
  const ctx = {
    all,
    byId,
    objects,
    rooms,
    add: (device, roomKey) => {
      const ids = Object.values(device.states).filter(Boolean);
      if (ids.some((id) => claimed.has(id))) {
        return false;
      }
      ids.forEach((id) => claimed.add(id));
      devices.push({ ...device, _room: roomKey });
      return true;
    },
    matching: (re, pred = () => true) => all.filter((o) => re.test(o.id) && pred(o)),
    read,
    scenes,
    t,
    locale,
  };

  // fixed order: devices with equal room, type and name (the final sort is stable) and scenes keep it
  const profiled = await applyProfiles(profiles, ctx);
  const generic = discoverGeneric({ ...ctx, claimed, weatherClaimed: Object.keys(profiled.weatherStates).length > 0 });
  discoverHue(ctx);
  discoverHomematic(ctx);
  const energy = profiled.energy;
  const weatherStates = Object.keys(profiled.weatherStates).length ? profiled.weatherStates : generic.weatherStates;

  /* ----------------------------------------------------------- finish ---- */
  const roomMap = new Map();
  for (const d of devices) {
    const roomName = explicitRoom(Object.values(d.states));
    const room = rooms.resolve(roomName ? rooms.key(roomName) : d._room);
    roomMap.set(room.id, room);
    d.room = room.id;
    delete d._room;
    // "Wohnzimmer Schrank" inside the room "Wohnzimmer" is shown as "Schrank"
    const stripped = d.name.replace(new RegExp(`^${escapeRegExp(room.name)}\\s+`, 'i'), '');
    if (stripped && stripped !== d.name && stripped.length > 2) {
      d.name = stripped[0].toUpperCase() + stripped.slice(1);
    }
  }
  const lightsOff = allLightsOffScene(devices, t);
  if (lightsOff) {
    scenes.unshift(lightsOff);
  }

  // stable ordering: rooms alphabetically, devices by room, type and name
  devices.sort((a, b) => a.room.localeCompare(b.room) || TYPE_ORDER[a.type] - TYPE_ORDER[b.type] || a.name.localeCompare(b.name, locale));
  const roomList = [...roomMap.values()].sort((a, b) => a.name.localeCompare(b.name, locale));

  return {
    rooms: roomList,
    devices,
    energy,
    scenes,
    weather: Object.keys(weatherStates).length ? { states: weatherStates } : null,
    integrations: profiled.found,
  };
}
