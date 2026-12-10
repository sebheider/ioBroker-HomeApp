/**
 * The `waste` section of the configuration: where the pickups come from (a calendar address or an uploaded
 * ICS file), reminder window, severity of the hints and the kinds of waste that never cause a hint.
 *
 * The configuration store cleans the section with {@link sanitizeWaste} whenever it is saved, and the
 * WasteService (service.js) cleans it again when it is configured, so the service never sees unexpected
 * values.
 */

import { ASSIGNABLE_KINDS, WASTE_FIELDS } from './kinds.js';

/** Where the pickups come from: a calendar address (downloaded regularly) or an uploaded ICS file. */
export const WASTE_SOURCES = ['url', 'file'];
/** Severities a waste hint may have. */
export const WASTE_SEVERITIES = ['warning', 'info'];
/** Default start of the reminder on the evening before a pickup ('HH:MM'). */
export const DEFAULT_REMIND_FROM = '17:00';
/** Default end of the reminder on the pickup day ('HH:MM'). */
export const DEFAULT_REMIND_UNTIL = '10:00';

const MAX_URL_LENGTH = 1000;
const MAX_FILE_NAME_LENGTH = 200;
/** Limits of the assignment of calendar entries to kinds (entry texts are cut like the calendar does). */
const MAX_MAPPING_RULES = 100;
const MAX_ENTRY_LENGTH = 120;
const MAX_OWN_LABEL_LENGTH = 40;
const MAX_HIDDEN_KINDS = 30;
/** Kind keys are `x:` plus at most 40 characters of the label (see kinds.js); a little slack on top. */
const MAX_KIND_KEY_LENGTH = 44;

/**
 * Converts a time of day to minutes since midnight.
 *
 * @param {unknown} time 'HH:MM' (hours 0–23, minutes 00–59)
 * @returns {number|null} the minutes, or null for anything that is no valid time
 */
export const toMinutes = (time) => {
  const m = /^(\d{1,2}):(\d{2})$/.exec(String(time ?? ''));
  return m && +m[1] < 24 && +m[2] < 60 ? +m[1] * 60 + +m[2] : null;
};

/**
 * Normalises a calendar address: `webcal://` / `webcals://` (the "subscribe" links of many calendars)
 * become `https://`; anything but http(s) is refused.
 *
 * @param {unknown} value
 * @returns {string} the address, or '' if it is not usable
 */
function calendarUrl(value) {
  const url = String(value ?? '')
    .trim()
    .slice(0, MAX_URL_LENGTH)
    .replace(/^webcals?:/i, 'https:');
  return /^https?:\/\//i.test(url) ? url : '';
}

/**
 * The uploaded file a configuration uses: its name (shown in the settings) and the time of the upload, which
 * identifies the stored file (see WasteService#importFile).
 *
 * @param {unknown} value
 * @returns {{name: string, importedAt: number}|null} null if missing or invalid
 */
export function importedFile(value) {
  if (!value || typeof value !== 'object') {
    return null;
  }
  const name = String(value.name ?? '')
    .trim()
    .slice(0, MAX_FILE_NAME_LENGTH);
  const importedAt = Number(value.importedAt);
  return name && Number.isSafeInteger(importedAt) && importedAt > 0 ? { name, importedAt } : null;
}

/**
 * The user's assignment of calendar entries to kinds: `{entry, kind, label}` with `kind` one of
 * ASSIGNABLE_KINDS or `auto` (recognised, only an own name). Rules without effect and repeated entries
 * are dropped.
 *
 * @param {unknown} value
 * @returns {{entry: string, kind: string, label: string}[]}
 */
export function sanitizeMapping(value) {
  const seen = new Set();
  const rules = [];
  for (const raw of Array.isArray(value) ? value : []) {
    if (!raw || typeof raw !== 'object') {
      continue;
    }
    const entry = String(raw.entry ?? '')
      .trim()
      .slice(0, MAX_ENTRY_LENGTH);
    const kind = ASSIGNABLE_KINDS.includes(raw.kind) ? raw.kind : 'auto';
    const label = String(raw.label ?? '')
      .trim()
      .slice(0, MAX_OWN_LABEL_LENGTH);
    if (!entry || seen.has(entry) || (kind === 'auto' && !label)) {
      continue;
    }
    seen.add(entry);
    rules.push({ entry, kind, label });
    if (rules.length >= MAX_MAPPING_RULES) {
      break;
    }
  }
  return rules;
}

/**
 * Cleans the `waste` config section. With the address as source the section names no file: switching to
 * the address deletes the imported calendar.
 *
 * @param {unknown} [section] stored section (anything; missing or invalid fields get their defaults)
 * @returns {{enabled: boolean, source: string, url: string, file: {name: string, importedAt: number}|null,
 *   field: string, mapping: object[], remindFrom: string, remindUntil: string, severity: string, hidden: string[]}}
 */
export function sanitizeWaste(section = {}) {
  const v = section && typeof section === 'object' ? section : {};
  const source = WASTE_SOURCES.includes(v.source) ? v.source : 'url';
  return {
    enabled: v.enabled === true,
    source,
    url: calendarUrl(v.url),
    file: source === 'file' ? importedFile(v.file) : null,
    // which event field names the kind, and the user's assignment of its entries (see kinds.js)
    field: WASTE_FIELDS.includes(v.field) ? v.field : 'summary',
    mapping: sanitizeMapping(v.mapping),
    remindFrom: toMinutes(v.remindFrom) === null ? DEFAULT_REMIND_FROM : String(v.remindFrom),
    remindUntil: toMinutes(v.remindUntil) === null ? DEFAULT_REMIND_UNTIL : String(v.remindUntil),
    severity: WASTE_SEVERITIES.includes(v.severity) ? v.severity : 'warning',
    hidden: (Array.isArray(v.hidden) ? v.hidden : []).map((k) => String(k).slice(0, MAX_KIND_KEY_LENGTH)).slice(0, MAX_HIDDEN_KINDS),
  };
}
