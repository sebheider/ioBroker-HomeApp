/**
 * Names, ids, icons and rooms of discovered devices.
 *
 * Object names of an ioBroker installation are user data and may be German or English (or translated
 * objects `{de, en, …}`); the keyword lists below therefore know both languages. Names the discovery
 * invents itself (rooms such as "Other", device names such as "Heating") come from the catalogs and are
 * worded in the language of the discovery run (see discovery.js); room ids are derived from the names.
 */
import { getServerLocale, translate } from '../i18n/index.js';

/**
 * Id for rooms and devices: "Küche Süd" -> "kueche_sued".
 *
 * @param {unknown} s
 * @returns {string}
 */
export const slug = (s) =>
  String(s)
    .toLowerCase()
    .replace(/ä/g, 'ae')
    .replace(/ö/g, 'oe')
    .replace(/ü/g, 'ue')
    .replace(/ß/g, 'ss')
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '');

/** Icon suggestion for a room, derived from its name (first match wins). */
const ROOM_ICONS = [
  [/wohn|living|lounge/i, 'sofa'],
  [/küche|kueche|kitchen/i, 'cooking'],
  [/ess|dining/i, 'utensils'],
  [/schlaf|bedroom/i, 'bed'],
  [/büro|buero|office|study/i, 'desk'],
  [/bad|bath/i, 'bath'],
  [/gäste|gaeste|wc|guest|toilet/i, 'shower'],
  [/garten|außen|aussen|terrasse|terasse|mauer|beet|garden|outdoor|outside|terrace|patio/i, 'trees'],
  [/keller|garage|basement|cellar/i, 'garage'],
  [/technik|heiz|utility|boiler/i, 'cpu'],
  [/wetter|weather/i, 'sun'],
  [/flur|diele|treppe|hall|corridor|stair/i, 'home'],
];
const roomIcon = (name) => ROOM_ICONS.find(([re]) => re.test(name))?.[1] || 'home';

/**
 * Room guess for devices without a room enum or a "floor - room - device" name: catalog key of the room a
 * room word in the device name stands for ("Küche Spots" -> kitchen). Only room words count – guessing
 * rooms from things ("floor lamp" -> living room) would only fit one particular home.
 */
const ROOM_KEYWORDS = [
  [/esszimmer|essbereich|dining/i, 'names.diningRoom'],
  [/wohnzimmer|living/i, 'names.livingRoom'],
  [/küche|kueche|kitchen/i, 'names.kitchen'],
  [/keller|basement|cellar/i, 'names.basement'],
  [/garten|terrasse|außen|aussen|garden|outdoor|outside|terrace|patio/i, 'names.outdoor'],
  [/schlafzimmer|bedroom/i, 'names.bedroom'],
  [/büro|buero|arbeitszimmer|office|study/i, 'names.office'],
  [/badezimmer|\bbad\b|bathroom/i, 'names.bathroom'],
];

/**
 * Catalog key of the room a device name suggests.
 *
 * @param {string} text device name
 * @returns {string} `names.*` key; `names.otherRoom` if nothing matches
 */
export const guessRoomKey = (text) => ROOM_KEYWORDS.find(([re]) => re.test(text))?.[1] || 'names.otherRoom';

/** Icon suggestion for a Hue scene, derived from its label. */
const SCENE_ICONS = [
  [/nacht|night/i, 'moon'],
  [/film|honolulu|movie|cinema/i, 'clapperboard'],
  [/lesen|konzentr|read|concentrat/i, 'desk'],
];

/**
 * Icon of a scene.
 *
 * @param {string} label scene name
 * @returns {string}
 */
export const sceneIcon = (label) => SCENE_ICONS.find(([re]) => re.test(label))?.[1] || 'light';

/** Icon suggestion for a light or switch, derived from its name (German and English; first match wins). */
const DEVICE_ICONS = [
  [/stehlampe|stehleuchte|floor lamp/i, 'lamp'],
  [/kaffee|coffee|espresso/i, 'coffee'],
  [/fernseher|\btv\b|television/i, 'tv'],
  [/waschmaschine|trockner|washing|dryer/i, 'washing'],
];

/**
 * Icon a device name suggests, or undefined (the device type's default icon applies).
 *
 * @param {string} name
 * @returns {string|undefined}
 */
export const iconFor = (name) => DEVICE_ICONS.find(([re]) => re.test(name))?.[1];
/** Heating actuators switch relays like lights but are none. */
export const HEATING_ACTUATOR = /heizaktor|heizung|heating/i;
/** Hue entertainment areas are no lamps. */
export const ENTERTAINMENT = /entertainment/i;

/**
 * Parent of an ioBroker id (everything before the last dot).
 *
 * @param {string} id ioBroker id
 * @returns {string} the parent id
 */
export const parentOf = (id) => id.slice(0, id.lastIndexOf('.'));

/**
 * Display name of an ioBroker object: a plain name, or the best translation of a name object
 * (the requested language, then English, then German, then any).
 *
 * @param {unknown} name `common.name`
 * @param {string} [locale]
 * @returns {string}
 */
export const objectName = (name, locale = getServerLocale()) =>
  (name && typeof name === 'object' ? name[locale] || name.en || name.de || Object.values(name)[0] : name) || '';

/**
 * Explicit room membership from the room enums (`enum.rooms.*`); a state's own membership takes
 * precedence over that of its channel or device.
 *
 * @param {Map<string, object>} objects
 * @param {string} [locale] language of translated room names
 * @returns {(ids: string[]) => string|null} room name of the first of `ids` (or their parents) that is a member
 */
export function enumRoomLookup(objects, locale) {
  const members = new Map();
  for (const [id, o] of [...objects].sort(([a], [b]) => a.localeCompare(b))) {
    if (!id.startsWith('enum.rooms.')) {
      continue;
    }
    for (const member of o.common?.members || []) {
      if (!members.has(member)) {
        members.set(member, objectName(o.common.name, locale) || id.slice('enum.rooms.'.length));
      }
    }
  }
  return (ids) => {
    let level = [...ids];
    while (level.length) {
      for (const id of level) {
        if (members.has(id)) {
          return members.get(id);
        }
      }
      level = [...new Set(level.map(parentOf).filter((id) => id.includes('.')))];
    }
    return null;
  };
}

/**
 * The first three segments of an id: adapter, instance and device ("hm-rpc.0.ABC123").
 *
 * @param {string} id ioBroker id
 * @returns {string} the device id
 */
export const deviceOf = (id) => id.split('.').slice(0, 3).join('.');

/**
 * Device name from an object name, without the technical parts adapters add to it: a Homematic channel
 * suffix ("Rollade:4.LEVEL", "Rollade:4") and a trailing state name ("Esstisch.bri" for `hue.0.Esstisch.bri`).
 *
 * @param {unknown} name object name
 * @param {string} [id] id of the object the name belongs to
 * @returns {string}
 */
export function cleanName(name, id = '') {
  let text = String(name || '')
    .trim()
    .replace(/:\d+(\..*)?$/, '');
  const state = id.split('.').pop();
  if (state && text.toLowerCase().endsWith(`.${state.toLowerCase()}`)) {
    text = text.slice(0, -state.length - 1);
  }
  return text.trim();
}

/**
 * Splits the naming convention "floor - room - device" (common on Homematic CCUs, usable with any adapter):
 * "EG - Küche - Rollade:4.LEVEL" -> { floor: 'EG', room: 'Küche', device: 'Rollade' }. Other names are
 * returned as the device name.
 *
 * @param {unknown} name
 * @returns {{floor: string|null, room: string|null, device: string}}
 */
export function parseFloorRoomName(name) {
  const clean = cleanName(name);
  const m = clean.match(/^(EG|OG|KG|DG|UG)\s*-\s*(.+?)\s*-\s*(.+)$/);
  if (m) {
    return { floor: m[1], room: m[2].trim(), device: m[3].trim() };
  }
  return { floor: null, room: null, device: clean };
}

/**
 * Collects rooms while devices are being added. A room name that exists on several floors (e.g. "Flur"
 * on EG and KG) is shown with its floor appended.
 */
export class RoomBook {
  /** @param {(key: string) => string} [t] translation of the discovery language */
  constructor(t = (key) => translate(getServerLocale(), key)) {
    this.t = t;
    this.floorsByRoom = new Map();
  }

  /**
   * Registers a room and returns a lazy key that is resolved in {@link resolve}.
   *
   * @param {string|null} room room name (user data); empty: the room "Other"
   * @param {string|null} [floor]
   */
  key(room, floor = null) {
    const name = room || this.t('names.otherRoom');
    const floors = this.floorsByRoom.get(name) || new Set();
    if (floor) {
      floors.add(floor);
    }
    this.floorsByRoom.set(name, floors);
    return { room: name, floor };
  }

  /**
   * Registers a room the discovery names itself ("Weather", "Garden", …).
   *
   * @param {string} key catalog key of the room name
   */
  named(key) {
    return this.key(this.t(key));
  }

  /**
   * Registers the room a device name suggests (see {@link guessRoomKey}).
   *
   * @param {string} text device name
   * @param {string|null} [floor]
   */
  guess(text, floor = null) {
    return this.key(this.t(guessRoomKey(text)), floor);
  }

  /**
   * Final room of a key, once all rooms are known.
   *
   * @param {{room: string, floor: string|null}} k
   * @returns {{id: string, name: string, icon: string}}
   */
  resolve(k) {
    const floors = this.floorsByRoom.get(k.room);
    const name = floors && floors.size > 1 && k.floor ? `${k.room} ${k.floor}` : k.room;
    return { id: slug(name), name, icon: roomIcon(k.room) };
  }
}
