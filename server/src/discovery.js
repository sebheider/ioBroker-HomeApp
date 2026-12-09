/**
 * Automatic device discovery.
 *
 * Scans the object list of an ioBroker installation and proposes ready-to-use devices (lights,
 * thermostats, blinds, sensors, air conditioners, heat pumps, lawn mowers, the PV system and the weather
 * station) together with rooms and scenes. All data comes from ioBroker: an area only appears once an
 * ioBroker adapter provides its datapoints.
 *
 * ioBroker roles and enum.functions.* are detected with @iobroker/type-detector;
 * enum.rooms.* takes precedence over room guesses.
 *
 * Three layers, in this order (a datapoint claimed by one layer is not used again by a later one):
 *   1. code for two adapters whose naming needs logic: hue (lights, plugs, scene buttons of room groups)
 *      and hm-rpc (Homematic / HomematicIP thermostats, blinds, switches, dimmers, sensors),
 *   2. integration profiles (integrations/): one declarative JSON file per adapter maps its datapoints onto
 *      the generic areas lawn mower, PV system, heat pump, air conditioner and weather station – built-in
 *      profiles plus the user's own ones in the instance data folder,
 *   3. the ioBroker standard roles (discovery/generic.js): lights, sockets, blinds, thermostats, sensors,
 *      air conditioners and a weather station of any adapter that sets them.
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
import { COFFEE, enumRoomLookup, objectName, RoomBook } from './discovery/names.js';
import { discoverGeneric } from './discovery/generic.js';
import { applyProfiles, loadProfiles } from './integrations/index.js';

/** The built-in profiles, for callers that do not pass the profiles of an instance (loaded on first use). */
let builtinProfiles = null;
const defaultProfiles = () => (builtinProfiles ??= loadProfiles().profiles);

/** Order of the device types in the result (rooms first, then this order, then the name). */
const TYPE_ORDER = { light: 0, switch: 1, thermostat: 2, climate: 3, heatpump: 4, blind: 5, sensor: 6, mower: 7 };

/**
 * Shared state of one discovery run, handed to every adapter module.
 * @typedef {object} DiscoveryContext
 * @property {object[]} all every state as `{id, name, role, type, …common}`
 * @property {Map<string, object>} byId the same, by id
 * @property {Map<string, object>} objects the full object list (channels, devices, enums)
 * @property {RoomBook} rooms rooms collected so far
 * @property {(device: object, roomKey: object) => void} add adds a device; its room is resolved at the end
 * @property {(re: RegExp, pred?: (o: object) => boolean) => object[]} matching states whose id matches `re`
 * @property {(id: string) => Promise<unknown>} read current value of a state
 * @property {object[]} scenes scenes collected so far
 * @property {(key: string, values?: object) => string} t catalog text in the language of the run
 * @property {string} locale language of the run
 */

/**
 * The scene "all lights off" built from every discovered light and plug (coffee machines and generic
 * sockets excluded); null without lights.
 */
function allLightsOffScene(devices, t) {
  const lights = devices.filter(
    (d) =>
      (d.type === 'light' || (d.type === 'switch' && !d.id.startsWith('auto_'))) &&
      (d.states.power || d.states.brightness) &&
      !COFFEE.test(d.name),
  );
  if (!lights.length) return null;
  return {
    id: 'alle_lichter_aus',
    name: t('discovery.allLightsOff'),
    icon: 'power',
    actions: lights.map((d) => ({ state: d.states.power || d.states.brightness, value: d.states.power ? false : 0 })),
  };
}

/**
 * Runs the discovery.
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

  /** @type {DiscoveryContext} */
  const ctx = {
    all,
    byId,
    objects,
    rooms,
    add: (device, roomKey) => devices.push({ ...device, _room: roomKey }),
    matching: (re, pred = () => true) => all.filter((o) => re.test(o.id) && pred(o)),
    read,
    scenes,
    t,
    locale,
  };

  // fixed order: devices with equal room, type and name (the final sort is stable) and scenes keep it
  discoverHue(ctx);
  discoverHomematic(ctx);
  const profiled = await applyProfiles(profiles, ctx);
  // roles and function enums add whatever the adapter-specific mappings did not claim
  const generic = discoverGeneric({ ...ctx, devices, weatherClaimed: Object.keys(profiled.weatherStates).length > 0 });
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
    if (stripped && stripped !== d.name && stripped.length > 2) d.name = stripped[0].toUpperCase() + stripped.slice(1);
  }
  const lightsOff = allLightsOffScene(devices, t);
  if (lightsOff) scenes.unshift(lightsOff);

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
