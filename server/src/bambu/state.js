/**
 * State of a Bambu Lab printer: partial reports are merged into the full state ({@link mergeReport}), which
 * is normalised to the shape of the OctoPrint source plus the Bambu details ({@link normalizeBambu}).
 *
 * The printer pushes its report over MQTT (see source.js); P1 / A1 printers only send the changed fields,
 * so the source keeps the merged report and normalises it on every read. Texts (state, stage, speed, error,
 * labels) are localized texts, rendered in the language of each browser.
 */
import { tr } from '../i18n/index.js';
import { isObj } from '../util/object.js';
import { trimText } from '../util/text.js';
import { readAms, readBambuTemps, readFans, readNozzles } from './hardware.js';
import { gcodeStateText, speedLevelText, stageText } from './labels.js';
import { modelName } from './models.js';
import { num } from './values.js';

/** `print_error` of a print cancelled by the user (0300_400C). */
export const CANCELLED_ERROR = 0x0300400c;

/** Severity of an HMS message by the high word of its code (an identifier; the browser shows the text). */
const HMS_SEVERITY = { 1: 'fatal', 2: 'serious', 3: 'common', 4: 'info' };

/** Stage number of "no stage" (idle). */
const NO_STAGE = 255;

/** Chamber light nodes of `lights_report` (the H2 series has two). */
const CHAMBER_LIGHT_NODES = ['chamber_light', 'chamber_light2'];

/**
 * Upper-case hex of a 32 bit value, split into two words: `0300_400C`.
 *
 * @param {unknown} n numeric value (number or numeric string)
 * @returns {string} hex words
 */
const hexWords = (n) => {
  const hex = (Number(n) >>> 0).toString(16).toUpperCase().padStart(8, '0');
  return `${hex.slice(0, 4)}_${hex.slice(4)}`;
};

/**
 * Whether `list` consists of objects with an `id` (AMS units, trays), which are merged by id.
 *
 * @param {unknown[]} list list of the report
 * @returns {boolean} true for a non-empty list of objects with an id
 */
const isIdList = (list) => list.length > 0 && list.every((e) => isObj(e) && e.id !== undefined);

/**
 * Merges a (partial) report into the known state without changing either. Objects are merged deeply;
 * lists of objects with an `id` (AMS units, trays) are merged by id – an entry with nothing but its id is
 * an empty slot and replaces the old one. Other lists replace the old ones.
 *
 * @param {object|null} base merged state so far
 * @param {object} patch new (partial) report
 * @returns {object}
 */
export function mergeReport(base, patch) {
  if (!isObj(patch)) {
    return base;
  }
  const out = isObj(base) ? { ...base } : {};
  for (const [k, v] of Object.entries(patch)) {
    const old = out[k];
    if (isObj(v) && isObj(old)) {
      out[k] = mergeReport(old, v);
    } else if (Array.isArray(v) && Array.isArray(old) && isIdList(v)) {
      out[k] = mergeById(old, v);
    } else {
      out[k] = v;
    }
  }
  return out;
}

/**
 * Merges the entries of `patch` into the entries of `old` with the same id (see {@link mergeReport}).
 *
 * @param {unknown[]} old entries of the merged state so far
 * @param {Array<{id: unknown}>} patch new entries with an id
 * @returns {object[]} merged entries
 */
function mergeById(old, patch) {
  const merged = old.filter((e) => isObj(e)).map((e) => ({ ...e }));
  for (const e of patch) {
    const i = merged.findIndex((m) => String(m.id) === String(e.id));
    const emptySlot = Object.keys(e).length === 1;
    if (i < 0) {
      merged.push(e);
    } else {
      merged[i] = emptySlot ? e : mergeReport(merged[i], e);
    }
  }
  return merged;
}

/**
 * Normalised state from `gcode_state`: PREPARE / SLICING count as printing (heating, levelling …), FINISH
 * as idle; FAILED is an error unless the user cancelled the print.
 *
 * @param {unknown} gcodeState
 * @param {boolean} [cancelled] the user cancelled the last print
 * @returns {'printing'|'paused'|'idle'|'error'|'connecting'|'offline'|'unknown'}
 */
export function bambuState(gcodeState, cancelled = false) {
  switch (String(gcodeState || '').toUpperCase()) {
    case 'RUNNING':
    case 'PREPARE':
    case 'SLICING':
      return 'printing';
    case 'PAUSE':
      return 'paused';
    case 'FINISH':
    case 'IDLE':
      return 'idle';
    case 'FAILED':
      return cancelled ? 'idle' : 'error';
    case 'INIT':
      return 'connecting';
    case 'OFFLINE':
      return 'offline';
    default:
      return 'unknown';
  }
}

/**
 * Error code as shown by Bambu Studio.
 *
 * @param {number} n `print_error` of the report
 * @returns {string} e.g. `0300_400C`
 */
export const errorCode = (n) => hexWords(n);

/**
 * HMS (health) messages of the report.
 *
 * @param {unknown} hms `hms` of the report
 * @returns {{code: string, severity: 'fatal'|'serious'|'common'|'info'|'unknown'}[]} e.g. `0300_0100_0001_0007`
 */
export function hmsList(hms) {
  if (!Array.isArray(hms)) {
    return [];
  }
  return hms
    .filter((e) => isObj(e) && num(e.attr) !== null && num(e.code) !== null)
    .map((e) => ({ code: `${hexWords(e.attr)}_${hexWords(e.code)}`, severity: HMS_SEVERITY[Number(e.code) >>> 16] ?? 'unknown' }));
}

/**
 * The job of the report in the browser's shape (Bambu reports neither size nor user nor estimate).
 *
 * @param {object} p merged report
 * @param {string} file display name of the printed file
 * @returns {object} job in the shape of the OctoPrint source
 */
const readJob = (p, file) => ({
  file,
  path: trimText(p.gcode_file, 300) || file,
  origin: p.print_type === 'cloud' ? 'cloud' : 'sdcard',
  size: null,
  user: null,
  estimatedPrintTime: null,
  filament: null,
});

/**
 * Progress of the report; the remaining time is reported in minutes and is 0 once the print ended.
 *
 * @param {object} p merged report
 * @param {boolean} active whether a print runs (printing or paused)
 * @param {number|null|undefined} printTime elapsed print time in seconds
 * @returns {{completion: number|null, printTime: number|null, printTimeLeft: number|null, printTimeLeftOrigin: null}}
 *   progress in the shape of the OctoPrint source
 */
function readProgress(p, active, printTime) {
  const completion = num(p.mc_percent);
  const left = num(p.mc_remaining_time);
  return {
    completion: completion === null ? null : Math.min(100, Math.max(0, completion)),
    printTime: printTime ?? null,
    printTimeLeft: left === null ? null : active ? left * 60 : 0,
    printTimeLeftOrigin: null,
  };
}

/**
 * Current print stage as text while a print runs, null otherwise.
 *
 * @param {object} p merged report
 * @param {boolean} active whether a print runs (printing or paused)
 * @returns {import('../i18n/index.js').I18nText|null} stage text
 */
function readStage(p, active) {
  const id = num(p.stage?._id ?? p.stg_cur);
  return active && id !== null && id >= 0 && id !== NO_STAGE ? stageText(id) : null;
}

/**
 * Chamber light: on while one of the chamber lights is on, null if the report has none.
 *
 * @param {object} p merged report
 * @returns {boolean|null} light state
 */
function readLight(p) {
  const lights = Array.isArray(p.lights_report) ? p.lights_report.filter(isObj) : [];
  const chamber = lights.filter((l) => CHAMBER_LIGHT_NODES.includes(l.node));
  return chamber.length ? chamber.some((l) => l.mode !== 'off') : null;
}

/**
 * Speed level with its name and the speed in percent, null if not reported.
 *
 * @param {object} p merged report
 * @returns {{level: number, label: import('../i18n/index.js').I18nText, percent: number|null}|null} speed level
 */
function readSpeed(p) {
  const level = num(p.spd_lvl);
  return level ? { level, label: speedLevelText(level), percent: num(p.spd_mag) } : null;
}

/**
 * Printer state in the shape of the OctoPrint source plus the Bambu details (`bambu`) of a merged report.
 *
 * @param {object} [p] merged report
 * @param {{model?: string|null, firmware?: string|null, cancelled?: boolean, printTime?: number|null,
 *   camera?: string|null, serial?: string|null}} [ctx] what the source knows beyond the report
 */
export function normalizeBambu(p = {}, ctx = {}) {
  const gcodeState = String(p.gcode_state || '').toUpperCase();
  const state = bambuState(gcodeState, ctx.cancelled);
  const active = state === 'printing' || state === 'paused';
  const file =
    trimText(p.subtask_name, 200) ||
    trimText(
      String(p.gcode_file || '')
        .split('/')
        .pop(),
      200,
    );
  const printError = num(p.print_error) ?? 0;
  const hasJob = Boolean(file) && gcodeState !== 'IDLE';
  const layerTotal = num(p.total_layer_num);
  return {
    state,
    stateText: gcodeStateText(gcodeState),
    printerError: printError && printError !== CANCELLED_ERROR ? tr('printer.printerErrorCode', { code: errorCode(printError) }) : null,
    job: hasJob ? readJob(p, file) : null,
    progress: hasJob ? readProgress(p, active, ctx.printTime) : null,
    temps: readBambuTemps(p, ctx.model),
    bambu: {
      model: ctx.model ? modelName(ctx.model) : null,
      firmware: ctx.firmware ?? null,
      serial: ctx.serial ?? null,
      stage: readStage(p, active),
      layer: layerTotal ? { current: num(p.layer_num) ?? 0, total: layerTotal } : null,
      speed: readSpeed(p),
      fans: readFans(p, ctx.model),
      light: readLight(p),
      ams: readAms(p),
      hms: hmsList(p.hms),
      wifi: num(String(p.wifi_signal ?? '').replace(/dBm$/i, '')),
      nozzles: readNozzles(p),
      sdcard: typeof p.sdcard === 'boolean' ? p.sdcard : null,
      timelapse: p.ipcam ? p.ipcam.timelapse === 'enable' : null,
      camera: ctx.camera ?? null,
    },
  };
}
