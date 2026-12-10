/**
 * Printer state from OctoPrint's answers: normalised state, job, progress and temperatures, plus the rule
 * that decides how a print ended.
 *
 * {@link normalizeStatus} turns the answers of `/api/job` and `/api/printer` into the state shape the
 * browser knows (the Bambu Lab source produces the same shape, see bambu/state.js). Sensor labels are
 * localized texts (see i18n/index.js), rendered in the language of each browser.
 */
import { tr } from '../i18n/index.js';
import { finiteOrNull, round1 } from '../util/number.js';
import { trimText } from '../util/text.js';

/** States in which a print job runs – the printer counts as "active". */
export const ACTIVE_STATES = new Set(['printing', 'pausing', 'paused', 'cancelling', 'finishing']);

/** Most points of a temperature curve sent to the browser. */
const TEMP_POINTS = 300;

/** From this completion (percent) on, a print that stopped counts as done. */
const DONE_COMPLETION = 99.5;

/** State flags of `/api/printer` in the order they are checked, with the state they stand for. */
const FLAG_STATES = [
  [['cancelling'], 'cancelling'],
  [['pausing'], 'pausing'],
  [['paused'], 'paused'],
  [['finishing'], 'finishing'],
  [['printing', 'resuming'], 'printing'],
  [['error'], 'error'],
  [['operational', 'ready'], 'idle'],
];

/**
 * Patterns of OctoPrint's state text in the order they are checked. Uploads to the SD card ("Sending
 * file to SD") keep the printer busy but are no print job, so they count as idle.
 */
const TEXT_STATES = [
  [/cancel/, 'cancelling'],
  [/pausing/, 'pausing'],
  [/paused/, 'paused'],
  [/finishing/, 'finishing'],
  [/error/, 'error'],
  [/offline|closed/, 'offline'],
  [/sending|transferring/, 'idle'],
  [/printing|starting|resuming/, 'printing'],
  [/connect|detect|opening/, 'connecting'],
  [/operational|ready/, 'idle'],
];

/**
 * Normalised printer state from OctoPrint's state text (`/api/job`) and – if the printer is connected –
 * its state flags (`/api/printer`), which win over the text.
 *
 * @param {string|undefined} stateText e.g. `Printing`, `Offline after error`
 * @param {Record<string, boolean>|null} [flags] `state.flags` of `/api/printer`
 * @returns {'offline'|'connecting'|'idle'|'printing'|'pausing'|'paused'|'cancelling'|'finishing'|'error'|'unknown'}
 */
export function printerState(stateText, flags) {
  if (flags && typeof flags === 'object') {
    const match = FLAG_STATES.find(([names]) => names.some((name) => flags[name]));
    if (match) {
      return match[1];
    }
  }
  const text = String(stateText || '').toLowerCase();
  if (!text) {
    return 'unknown';
  }
  return TEXT_STATES.find(([pattern]) => pattern.test(text))?.[1] ?? 'unknown';
}

/**
 * Display name of hotend `index` of `count` (numbered only when there are several).
 *
 * @param {number} index 0-based hotend index
 * @param {number} count number of hotends
 * @returns {import('../i18n/index.js').I18nText} localized name
 */
const toolLabel = (index, count) => (count > 1 ? tr('printer.nozzleNumber', { number: index + 1 }) : tr('printer.nozzle'));

/**
 * Hotends (tool0 … n), bed and chamber with actual and target temperature; other sensors of the firmware
 * (ambient, probe …) are left out, as are sensors without an actual value.
 *
 * @param {object|null|undefined} temperature `temperature` of `/api/printer` or one history entry
 * @returns {{key: string, label: import('../i18n/index.js').I18nText, actual: number, target: number|null}[]}
 */
export function readTemps(temperature) {
  if (!temperature || typeof temperature !== 'object') {
    return [];
  }
  const tools = Object.keys(temperature)
    .filter((key) => /^tool\d+$/.test(key))
    .sort((a, b) => Number(a.slice(4)) - Number(b.slice(4)));
  const out = [];
  const add = (key, label) => {
    const entry = temperature[key];
    const actual = finiteOrNull(entry?.actual);
    if (actual !== null) {
      out.push({ key, label, actual: round1(actual), target: round1(finiteOrNull(entry.target)) });
    }
  };
  tools.forEach((key, i) => add(key, toolLabel(i, tools.length)));
  add('bed', tr('printer.bed'));
  add('chamber', tr('printer.chamber'));
  return out;
}

/**
 * Temperature curves from OctoPrint's history (`time` in Unix seconds), thinned out to at most
 * {@link TEMP_POINTS} points each; the newest entry is always included.
 *
 * @param {object[]|undefined} history `temperature.history` of `/api/printer?history=true`
 * @returns {Record<string, {label: import('../i18n/index.js').I18nText, actual: [number, number][],
 *   target: [number, number][]}>} curves per sensor key, points as `[ms, °C]`
 */
export function tempHistory(history) {
  const list = Array.isArray(history) ? history.filter((e) => e && Number.isFinite(Number(e.time))) : [];
  const out = {};
  if (!list.length) {
    return out;
  }
  const sensors = readTemps(list.at(-1));
  const step = Math.max(1, Math.ceil(list.length / TEMP_POINTS));
  for (let i = (list.length - 1) % step; i < list.length; i += step) {
    const entry = list[i];
    const t = Number(entry.time) * 1000;
    for (const { key, label } of sensors) {
      const actual = finiteOrNull(entry[key]?.actual);
      if (actual === null) {
        continue;
      }
      const curve = (out[key] ??= { label, actual: [], target: [] });
      curve.actual.push([t, round1(actual)]);
      const target = finiteOrNull(entry[key]?.target);
      if (target !== null) {
        curve.target.push([t, round1(target)]);
      }
    }
  }
  return out;
}

/**
 * Total filament length (mm) of all tools of a job, null if unknown.
 *
 * @param {Record<string, {length?: number}|null>|null|undefined} filament `job.filament` of `/api/job` (per tool)
 * @returns {number|null} rounded length in mm
 */
function filamentLength(filament) {
  if (!filament || typeof filament !== 'object') {
    return null;
  }
  const total = Object.values(filament).reduce((sum, tool) => sum + (finiteOrNull(tool?.length) ?? 0), 0);
  return total > 0 ? Math.round(total) : null;
}

/**
 * The job of `/api/job` in the browser's shape, null without a file.
 *
 * @param {object|null|undefined} job answer of `/api/job`
 * @returns {{file: string, path: string, origin: 'sdcard'|'local', size: number|null, user: string|null,
 *   estimatedPrintTime: number|null, filament: number|null}|null} the job
 */
function readJob(job) {
  const file = job?.job?.file;
  if (!file?.name) {
    return null;
  }
  return {
    file: trimText(file.display || file.name, 200),
    path: trimText(file.path || file.name, 300),
    origin: file.origin === 'sdcard' ? 'sdcard' : 'local',
    size: finiteOrNull(file.size),
    user: job.job.user ? trimText(job.job.user, 80) : null,
    estimatedPrintTime: finiteOrNull(job.job.estimatedPrintTime),
    filament: filamentLength(job.job.filament),
  };
}

/**
 * The progress of `/api/job` (completion limited to 0 … 100), null if missing.
 *
 * @param {object|null|undefined} progress `progress` of `/api/job`
 * @returns {{completion: number|null, printTime: number|null, printTimeLeft: number|null,
 *   printTimeLeftOrigin: string|null}|null} the progress
 */
function readProgress(progress) {
  if (!progress || typeof progress !== 'object') {
    return null;
  }
  const completion = finiteOrNull(progress.completion);
  return {
    completion: completion === null ? null : Math.min(100, Math.max(0, completion)),
    printTime: finiteOrNull(progress.printTime),
    printTimeLeft: finiteOrNull(progress.printTimeLeft),
    printTimeLeftOrigin: progress.printTimeLeftOrigin ? trimText(progress.printTimeLeftOrigin, 40) : null,
  };
}

/**
 * Printer state, job, progress and temperatures from the answers of `/api/job` and `/api/printer`.
 * `stateText` and `printerError` are OctoPrint's own (English) texts.
 *
 * @param {{job?: object|null, printer?: object|null}} [answers] `printer` is null while the printer is
 *   not connected to OctoPrint (409)
 */
export function normalizeStatus({ job, printer } = {}) {
  const stateText = trimText(job?.state || printer?.state?.text, 120);
  return {
    state: printerState(stateText, printer?.state?.flags ?? null),
    stateText,
    printerError: trimText(printer?.state?.error || job?.error, 300) || null,
    job: readJob(job),
    progress: readProgress(job?.progress),
    temps: readTemps(printer?.temperature),
  };
}

/**
 * How a print ended.
 *
 * @param {string|null} lastState last state while the print was active
 * @param {number|null} lastCompletion last known completion (percent)
 * @param {{state?: string, progress?: {completion?: number|null}|null}} now first state after the print
 * @returns {'done'|'cancelled'|'error'}
 */
export function finishReason(lastState, lastCompletion, now) {
  if (now?.state === 'error') {
    return 'error';
  }
  if (lastState === 'cancelling') {
    return 'cancelled';
  }
  const completion = now?.progress?.completion ?? lastCompletion ?? 0;
  if (lastState === 'finishing' || completion >= DONE_COMPLETION) {
    return 'done';
  }
  if (now?.state === 'offline') {
    return 'error';
  }
  return 'cancelled';
}
