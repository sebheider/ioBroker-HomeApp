/**
 * Hardware details of a Bambu Lab report: AMS units and spools, fans, nozzles and temperatures.
 *
 * Printers with two nozzles (H2D, X2D …) report per extruder: extruder 0 is the right, 1 the left nozzle.
 * Display texts come from labels.js and are localized per receiver; the identifiers the browser compares
 * (`nozzle: 'left' | 'right'` of a spool, `key` of fans and temperatures) stay plain strings.
 */
import { tr } from '../i18n/index.js';
import { round1 } from '../util/number.js';
import { isObj } from '../util/object.js';
import { trimText } from '../util/text.js';
import { externalSpoolLabel, fanLabel, nozzleLabel, nozzleTypeName } from './labels.js';
import { AUX2_FAN_MODELS, CHAMBER_MODELS } from './models.js';
import { num, unpack } from './values.js';

/** Fans of a report: field with the raw speed (0 … 15) and the fan identifier sent to the browser. */
const FAN_FIELDS = [
  ['cooling_fan_speed', 'part'],
  ['big_fan1_speed', 'aux'],
  ['big_fan2_speed', 'chamber'],
  ['heatbreak_fan_speed', 'heatbreak'],
];
/** Highest raw fan speed. */
const MAX_FAN_RAW = 15;
/** Id of the second aux fan in `device.airduct.parts` (P2S, X2D; reported in percent). */
const AUX2_FAN_PART = 160;

/** `ams.tray_now`: no filament loaded, external spool, first id of the single-slot AMS HT units. */
const TRAY_NONE = 255;
const TRAY_EXTERNAL = 254;
const AMS_HT_FIRST_ID = 128;
/** Unit numbers of the external spools (`vir_slot` of the dual-nozzle printers: 254 left, 255 right). */
const EXTERNAL_LEFT = 254;
const EXTERNAL_RIGHT = 255;
/** `snow` of an extruder: no filament loaded (whole value) / no slot (low byte). */
const SNOW_NONE_SLOT = 0xff;
/** `device.extruder.state` bits 4 … 7: the nozzle in use. */
const ACTIVE_NOZZLE_SHIFT = 4;

/**
 * Fan speed in percent from the raw value 0 … 15, in steps of 10 % like Bambu Studio.
 *
 * @param {unknown} raw
 * @returns {number|null}
 */
export const fanPercent = (raw) => {
  const n = num(raw);
  return n === null ? null : Math.min(100, Math.ceil(((n / MAX_FAN_RAW) * 100) / 10) * 10);
};

/**
 * Filament colour `RRGGBBAA` as `#rrggbb` (null if missing or invalid).
 *
 * @param {unknown} c `tray_color` of the report
 * @returns {string|null} CSS colour
 */
const trayColor = (c) => (/^[0-9a-f]{6}/i.test(String(c || '')) ? `#${String(c).slice(0, 6).toLowerCase()}` : null);

/**
 * Side of extruder / nozzle `id`: 0 is the right, 1 the left one.
 *
 * @param {number|string} id extruder or nozzle id of the report
 * @returns {'left'|'right'} side of the nozzle
 */
const sideOf = (id) => (Number(id) === 0 ? 'right' : 'left');

/**
 * Extruders 0 and 1 of `device.extruder.info` (only printers of the newer generation report them).
 *
 * @param {object} p merged report
 * @returns {object[]} extruder entries of the report
 */
const extruderList = (p) =>
  Array.isArray(p.device?.extruder?.info) ? p.device.extruder.info.filter((e) => isObj(e) && [0, 1].includes(Number(e.id))) : [];

/**
 * Whether the printer has two nozzles (H2D, X2D …).
 *
 * @param {object} p merged report
 * @returns {boolean} true with two nozzles
 */
const isDualNozzle = (p) => extruderList(p).length > 1;

/**
 * Index of the nozzle in use (0 right, 1 left; 15 while switching).
 *
 * @param {object} p merged report
 * @returns {number} nozzle index
 */
const activeNozzle = (p) => {
  const state = num(p.device?.extruder?.state);
  return state === null ? 0 : (state >> ACTIVE_NOZZLE_SHIFT) & 0xf;
};

/**
 * One AMS slot or external spool.
 *
 * @param {object} t tray of the report
 * @param {{active: boolean, nozzle: 'left'|'right'|null}} loaded see {@link readAms}
 */
function readTray(t, loaded) {
  const type = trimText(t.tray_type, 30);
  if (!type) {
    return { id: trimText(t.id, 8), empty: true, ...loaded };
  }
  const remain = num(t.remain);
  return {
    id: trimText(t.id, 8),
    empty: false,
    ...loaded,
    type,
    name: trimText(t.tray_sub_brands, 60) || null,
    color: trayColor(t.tray_color),
    // third-party spools report -1
    remain: remain !== null && remain >= 0 ? Math.min(100, remain) : null,
    nozzleMin: num(t.nozzle_temp_min),
    nozzleMax: num(t.nozzle_temp_max),
  };
}

/**
 * Filament loaded per nozzle as `[{ nozzle, unit, slot }]` (unit 254 / 255 = external spool). Newer
 * printers report it per extruder (`snow` = unit << 8 | slot), older ones in `ams.tray_now`
 * (unit * 4 + slot, AMS HT units from 128, 254 = external spool, 255 = none).
 *
 * @param {object} [p] merged report
 * @returns {{nozzle: number, unit: number, slot: number}[]} loaded filament per nozzle
 */
function loadedFilament(p = {}) {
  const extruders = extruderList(p).filter((e) => num(e.snow) !== null);
  if (extruders.length) {
    return extruders
      .map((e) => ({ nozzle: Number(e.id), unit: num(e.snow) >> 8, slot: num(e.snow) & 0xff }))
      .filter((l) => l.slot !== SNOW_NONE_SLOT);
  }
  const now = num(p.ams?.tray_now);
  if (now === null || now === TRAY_NONE) {
    return [];
  }
  if (now === TRAY_EXTERNAL) {
    return [{ nozzle: 0, unit: TRAY_EXTERNAL, slot: 0 }];
  }
  return [now >= AMS_HT_FIRST_ID ? { nozzle: 0, unit: now, slot: 0 } : { nozzle: 0, unit: now >> 2, slot: now & 3 }];
}

/**
 * Display name of an AMS unit: `AMS A` … or `AMS HT 1` … (the same in every language).
 *
 * @param {number} id unit number of the report
 * @returns {string} display name
 */
const amsName = (id) => (id >= AMS_HT_FIRST_ID ? `AMS HT ${id - AMS_HT_FIRST_ID + 1}` : `AMS ${String.fromCharCode(65 + (id % 26))}`);

/**
 * AMS units with their slots and the external spools (`vir_slot` of the dual-nozzle printers, `vt_tray` of
 * older ones). `active` marks the spool of the nozzle in use; `nozzle` tells dual-nozzle printers which
 * side a spool feeds (`'left'` / `'right'`, an identifier – the external spools' `label` is the text).
 *
 * @param {object} [p] merged report
 */
export function readAms(p = {}) {
  const dual = isDualNozzle(p);
  const loaded = loadedFilament(p);
  const current = activeNozzle(p);
  const mark = (match) => {
    const feeds = loaded.filter(match);
    return { active: feeds.some((l) => l.nozzle === current), nozzle: dual && feeds.length ? sideOf(feeds[0].nozzle) : null };
  };
  const units = (Array.isArray(p.ams?.ams) ? p.ams.ams : []).filter(isObj).map((u) => {
    const id = num(u.id) ?? 0;
    const humidityRaw = num(u.humidity_raw);
    const temp = num(u.temp);
    return {
      id,
      name: amsName(id),
      humidity: humidityRaw !== null && humidityRaw > 0 ? humidityRaw : null,
      humidityLevel: num(u.humidity),
      temp: temp !== null && temp > 0 ? round1(temp) : null,
      trays: (Array.isArray(u.tray) ? u.tray : []).filter(isObj).map((t) =>
        readTray(
          t,
          mark((l) => l.unit === id && l.slot === num(t.id)),
        ),
      ),
    };
  });
  const slots = Array.isArray(p.vir_slot) ? p.vir_slot.filter(isObj) : isObj(p.vt_tray) ? [p.vt_tray] : [];
  const external = slots
    .map((t) => {
      const id = num(t.id);
      const side = !dual ? null : id === EXTERNAL_LEFT ? 'left' : id === EXTERNAL_RIGHT ? 'right' : null;
      // a single external spool is fed by whatever external unit is loaded
      const loadedHere = mark((l) => l.unit >= TRAY_EXTERNAL && (slots.length === 1 || l.unit === id));
      return { ...readTray(t, loadedHere), label: externalSpoolLabel(side) };
    })
    .filter((t) => !t.empty)
    .sort((a, b) => Number(a.id) - Number(b.id));
  return { units, external };
}

/**
 * Fans in percent with their (localized) names; the X2D names them like its screen and – like the P2S –
 * has a second aux fan.
 *
 * @param {object} [p] merged report
 * @param {string|null} [model] model code
 * @returns {{key: string, label: import('../i18n/index.js').I18nText, percent: number|null}[]}
 */
export function readFans(p = {}, model = null) {
  const fans = FAN_FIELDS.filter(([field]) => p[field] !== undefined).map(([field, key]) => ({ key, percent: fanPercent(p[field]) }));
  const parts = AUX2_FAN_MODELS.has(model) && Array.isArray(p.device?.airduct?.parts) ? p.device.airduct.parts : [];
  const aux2 = parts.find((x) => isObj(x) && Number(x.id) === AUX2_FAN_PART);
  if (aux2) {
    const percent = num(aux2.state);
    const at = fans.findIndex((f) => f.key === 'aux');
    fans.splice(at < 0 ? fans.length : at + 1, 0, {
      key: 'aux2',
      percent: percent !== null && percent >= 0 && percent <= 100 ? percent : null,
    });
  }
  return fans.map(({ key, percent }) => ({ key, label: fanLabel(key, model), percent }));
}

/**
 * Nozzle(s) with diameter and type; `active` (only with two nozzles) marks the one in use.
 *
 * @param {object} [p] merged report
 */
export function readNozzles(p = {}) {
  const info = Array.isArray(p.device?.nozzle?.info) ? p.device.nozzle.info.filter((n) => isObj(n) && [0, 1].includes(Number(n.id))) : [];
  if (info.length > 1 && isDualNozzle(p)) {
    const current = activeNozzle(p);
    return info
      .sort((a, b) => Number(a.id) - Number(b.id))
      .map((n) => ({
        label: nozzleLabel(sideOf(n.id)),
        diameter: num(n.diameter) || null,
        type: nozzleTypeName(n.type),
        active: Number(n.id) === current,
      }))
      .filter((n) => n.diameter || n.type);
  }
  const diameter = num(p.nozzle_diameter) || num(info[0]?.diameter) || null;
  const type = nozzleTypeName(p.nozzle_type) ?? nozzleTypeName(info[0]?.type);
  return diameter || type ? [{ label: nozzleLabel(null), diameter, type, active: null }] : [];
}

/**
 * Temperatures: nozzle(s), bed and – where the model has a sensor – chamber. Newer firmware reports packed
 * values per extruder and in `device.bed` / `device.ctc`, older firmware flat fields.
 *
 * @param {object} p merged report
 * @param {string|null} model model code
 * @returns {{key: string, label: import('../i18n/index.js').I18nText, actual: number, target: number|null}[]}
 */
export function readBambuTemps(p, model) {
  const out = [];
  const add = (key, label, actual, target) => {
    if (actual === null) {
      return;
    }
    out.push({ key, label, actual: round1(actual), target: target === null ? null : round1(target) });
  };
  const extruders = p.device?.extruder?.info;
  if (Array.isArray(extruders) && extruders.some((e) => isObj(e) && e.temp !== undefined)) {
    const list = extruders.filter((e) => isObj(e) && unpack(e.temp) && [0, 1].includes(Number(e.id)));
    for (const e of list.sort((a, b) => Number(a.id) - Number(b.id))) {
      const t = unpack(e.temp);
      add(`tool${Number(e.id)}`, nozzleLabel(list.length > 1 ? sideOf(e.id) : null), t.actual, t.target);
    }
  } else {
    add('tool0', nozzleLabel(null), num(p.nozzle_temper), num(p.nozzle_target_temper));
  }
  const bed = unpack(p.device?.bed?.info?.temp);
  if (bed) {
    add('bed', tr('printer.bed'), bed.actual, bed.target);
  } else {
    add('bed', tr('printer.bed'), num(p.bed_temper), num(p.bed_target_temper));
  }
  const chamber = unpack(p.device?.ctc?.info?.temp);
  if (chamber) {
    add('chamber', tr('printer.chamber'), chamber.actual, chamber.target || null);
  } else if (CHAMBER_MODELS.has(model)) {
    add('chamber', tr('printer.chamber'), num(p.chamber_temper), null);
  }
  return out;
}
