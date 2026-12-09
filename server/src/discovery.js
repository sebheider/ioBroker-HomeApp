/**
 * Automatic device discovery.
 *
 * Scans the object list of an ioBroker installation and proposes ready-to-use devices (lights,
 * thermostats, blinds, sensors, climate units, heat pump, robotic mowers, energy system) together with
 * rooms and scenes.
 *
 * ioBroker roles and enum.functions.* are detected with @iobroker/type-detector;
 * enum.rooms.* takes precedence over room guesses.
 *
 * Additional adapter-specific mappings (also used when metadata is missing):
 *   - hue            (lights, smart plugs, scene buttons of room groups)
 *   - hm-rpc         (Homematic / HomematicIP: thermostats, blinds, switches, dimmers, sensors)
 *   - e3dc-rscp      (E3/DC home power station: PV, battery, grid, house, wallbox)
 *   - daikin-cloud   (Daikin air conditioners and Altherma heat pumps)
 *   - mqtt "WeatherMan" weather station (outdoor temperature, wind, rain, UV, ...): sensors plus the
 *     datapoint mapping for the weather block of the dashboard
 *   - navimow        (Segway Navimow robotic mowers: state, battery, progress, position, map track, commands)
 *
 * The result is only a *proposal*: the settings page (POST /api/discovery, routes/core.js) lets the user
 * review and merge it into the configuration by id. Nothing in here writes to ioBroker.
 *
 * Language: names the discovery invents (rooms like "Other", devices like "Heating", the scene "All lights
 * off", mode labels) are worded in one language per run – the server language unless the caller asks for
 * another one – because they are stored in the configuration. Object names of the installation are user
 * data; translated names (`{de, en}`) are picked in the same language.
 *
 * Every adapter has its own module in discovery/ (hue, homematic, e3dc, daikin, weatherman, navimow);
 * discovery/names.js holds the shared naming and room helpers.
 */
import { getServerLocale, translate } from './i18n/index.js';
import { escapeRegExp } from './util/text.js';
import { discoverDaikin } from './discovery/daikin.js';
import { discoverE3dc } from './discovery/e3dc.js';
import { discoverHomematic } from './discovery/homematic.js';
import { discoverHue } from './discovery/hue.js';
import { COFFEE, enumRoomLookup, objectName, RoomBook } from './discovery/names.js';
import { discoverGeneric } from './discovery/generic.js';
import { discoverNavimow } from './discovery/navimow.js';
import { discoverWeatherStation, weatherStationStates } from './discovery/weatherman.js';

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
    (d) => (d.type === 'light' || (d.type === 'switch' && !d.id.startsWith('auto_'))) && (d.states.power || d.states.brightness) && !COFFEE.test(d.name),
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
 * @param {{locale?: string}} [opts] language of the invented names (default: the server language)
 * @returns {Promise<{rooms: object[], devices: object[], energy: object|null, scenes: object[], weather: {states: object}|null}>}
 */
export async function discover(objects, read, { locale = getServerLocale() } = {}) {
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
  const energy = discoverE3dc(ctx);
  await discoverDaikin(ctx);
  discoverWeatherStation(ctx);
  await discoverNavimow(ctx);
  const weatherStates = weatherStationStates(ctx);
  // roles and function enums add whatever the adapter-specific mappings did not claim
  discoverGeneric({ ...ctx, devices });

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

  return { rooms: roomList, devices, energy, scenes, weather: Object.keys(weatherStates).length ? { states: weatherStates } : null };
}
