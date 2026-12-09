/**
 * The `waste` section of the configuration: calendar address, reminder window, severity of the hints
 * and the kinds of waste that never cause a hint.
 *
 * The configuration store cleans the section with {@link sanitizeWaste} whenever it is saved, and the
 * WasteService (service.js) cleans it again when it is configured, so the service never sees unexpected
 * values.
 */

/** Severities a waste hint may have. */
export const WASTE_SEVERITIES = ['warning', 'info'];
/** Default start of the reminder on the evening before a pickup ('HH:MM'). */
export const DEFAULT_REMIND_FROM = '17:00';
/** Default end of the reminder on the pickup day ('HH:MM'). */
export const DEFAULT_REMIND_UNTIL = '10:00';

const MAX_URL_LENGTH = 1000;
const MAX_HIDDEN_KINDS = 30;
/** Kind keys are `x:` plus at most 40 characters of the label (see kinds.js); a little slack on top. */
const MAX_KIND_KEY_LENGTH = 44;

/**
 * Converts a time of day to minutes since midnight.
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
 * Cleans the `waste` config section.
 * @param {unknown} [section] stored section (anything; missing or invalid fields get their defaults)
 * @returns {{enabled: boolean, url: string, remindFrom: string, remindUntil: string, severity: string, hidden: string[]}}
 */
export function sanitizeWaste(section = {}) {
  const v = section && typeof section === 'object' ? section : {};
  return {
    enabled: v.enabled === true,
    url: calendarUrl(v.url),
    remindFrom: toMinutes(v.remindFrom) === null ? DEFAULT_REMIND_FROM : String(v.remindFrom),
    remindUntil: toMinutes(v.remindUntil) === null ? DEFAULT_REMIND_UNTIL : String(v.remindUntil),
    severity: WASTE_SEVERITIES.includes(v.severity) ? v.severity : 'warning',
    hidden: (Array.isArray(v.hidden) ? v.hidden : []).map((k) => String(k).slice(0, MAX_KIND_KEY_LENGTH)).slice(0, MAX_HIDDEN_KINDS),
  };
}
