/**
 * Pop-up schedule rules: WHEN which kind of camera detection may pop up in the app.
 *
 * A rule (stored in `app.popupRules`, edited on the settings page):
 *   {
 *     id, name, enabled,
 *     kinds:   ['motion', 'people']      kinds of detection the rule applies to
 *     days:    [0..6]                    weekdays (JavaScript numbering: 0 = Sunday ... 6 = Saturday)
 *     from:    'HH:MM', to: 'HH:MM'      time window, `from` inclusive, `to` exclusive
 *     cameras: ['21', ...]               empty = all cameras
 *   }
 *
 * Time windows may run over midnight (from 22:00 to 06:00). The part after midnight counts for the weekday
 * on which the window started. `from` equal to `to` means "the whole day".
 *
 * Semantics: if at least one rule is enabled, a pop-up is shown only when one of the enabled rules matches.
 * Without any enabled rule the global switches decide (always on or off). Times are the local time of the
 * ioBroker host. The motion hub (motion.js) asks {@link kindPopupAllowed} for every detection; the kiosk
 * settings and the Pushover quiet hours reuse {@link toMinutes}.
 */
import { getServerLocale, translate } from './i18n/index.js';

/** Every weekday (JavaScript numbering: 0 = Sunday … 6 = Saturday). */
export const ALL_DAYS = [0, 1, 2, 3, 4, 5, 6];
/** Kinds of detection: normal motion and advanced detection (people). */
export const KINDS = ['motion', 'people'];

const MINUTES_PER_DAY = 24 * 60;
/** Limits of the stored rules. */
const MAX_RULES = 50;
const MAX_ID_LENGTH = 40;
const MAX_NAME_LENGTH = 60;
const MAX_CAMERAS = 100;
/** Time stored for a missing or invalid `from` / `to`. */
const MIDNIGHT = '00:00';

/**
 * Parses a time of day.
 *
 * @param {unknown} text "HH:MM" (24:00 allowed)
 * @returns {number|null} minutes since midnight, or null if invalid (e.g. "10:75")
 */
export function toMinutes(text) {
  const match = /^(\d{1,2}):(\d{2})$/.exec(String(text ?? ''));
  if (!match || Number(match[2]) > 59) {
    return null;
  }
  const minutes = Number(match[1]) * 60 + Number(match[2]);
  return minutes <= MINUTES_PER_DAY ? minutes : null;
}

/**
 * True if `now` lies inside the rule's weekdays and time window.
 *
 * @param {{days?: number[], from?: string, to?: string}} rule
 * @param {Date} [now]
 */
export function inWindow(rule, now = new Date()) {
  const days = Array.isArray(rule.days) && rule.days.length ? rule.days.map(Number) : ALL_DAYS;
  const from = toMinutes(rule.from) ?? 0;
  const to = toMinutes(rule.to) ?? 0;
  const minutes = now.getHours() * 60 + now.getMinutes();
  const today = now.getDay();
  const yesterday = (today + 6) % 7;
  if (from === to) {
    return days.includes(today);
  } // whole day
  if (from < to) {
    return minutes >= from && minutes < to && days.includes(today);
  }
  // overnight window: the evening part belongs to today, the morning part to the day before
  return (minutes >= from && days.includes(today)) || (minutes < to && days.includes(yesterday));
}

/**
 * True if the rule applies to this kind of detection and camera right now.
 *
 * @param {object} rule
 * @param {'motion'|'people'} kind
 * @param {string|number} cameraId
 * @param {Date} [now]
 */
export function ruleMatches(rule, kind, cameraId, now = new Date()) {
  const kinds = Array.isArray(rule.kinds) && rule.kinds.length ? rule.kinds : KINDS;
  if (!kinds.includes(kind)) {
    return false;
  }
  const cameras = Array.isArray(rule.cameras) ? rule.cameras.map(String) : [];
  if (cameras.length && !cameras.includes(String(cameraId))) {
    return false;
  }
  return inWindow(rule, now);
}

/**
 * Decides by the schedule rules alone whether a detection of `kind` on `cameraId` may pop up at `now`.
 *
 * @param {{popupRules?: object[]}|undefined} app the `app` section of the configuration
 * @param {'motion'|'people'} kind
 * @param {string|number} cameraId
 * @param {Date} [now]
 */
export function popupAllowed(app, kind, cameraId, now = new Date()) {
  const rules = (app?.popupRules || []).filter((rule) => rule && rule.enabled !== false);
  if (!rules.length) {
    return true;
  }
  return rules.some((rule) => ruleMatches(rule, kind, cameraId, now));
}

/**
 * Global decision for a detection: the app-wide switch of the kind (`motionPopup` / `peoplePopup`) AND the
 * schedule rules. Per-camera switches are not part of this (see MotionHub).
 *
 * @param {object|undefined} app the `app` section of the configuration
 * @param {'motion'|'people'} kind
 * @param {string|number} cameraId
 * @param {Date} [now]
 */
export function kindPopupAllowed(app, kind, cameraId, now = new Date()) {
  const kindOn = kind === 'people' ? app?.peoplePopup !== false : app?.motionPopup !== false;
  return kindOn && popupAllowed(app, kind, cameraId, now);
}

/**
 * A list from the browser, or `fallback` when it is no list.
 *
 * @param {unknown} value value from the browser
 * @param {unknown[]} fallback list used when `value` is no array
 */
const listOr = (value, fallback) => (Array.isArray(value) ? value : fallback);

/**
 * Cleans the rules coming from the browser (types, ranges, unknown fields). A rule without a name gets a
 * numbered default name in the server language (it is stored like a name the user typed).
 *
 * @param {unknown} rules
 * @returns {object[]}
 */
export function sanitizeRules(rules) {
  if (!Array.isArray(rules)) {
    return [];
  }
  return rules.slice(0, MAX_RULES).map((rule, i) => ({
    // `regel_<n>` matches the ids the settings page generates
    id: String(rule?.id || `regel_${i + 1}`).slice(0, MAX_ID_LENGTH),
    name: String(rule?.name || translate(getServerLocale(), 'popupRules.defaultName', { number: i + 1 })).slice(0, MAX_NAME_LENGTH),
    enabled: rule?.enabled !== false,
    kinds: listOr(rule?.kinds, KINDS).filter((kind) => KINDS.includes(kind)),
    days: listOr(rule?.days, ALL_DAYS)
      .map(Number)
      .filter((day) => ALL_DAYS.includes(day)),
    from: toMinutes(rule?.from) === null ? MIDNIGHT : String(rule.from),
    to: toMinutes(rule?.to) === null ? MIDNIGHT : String(rule.to),
    cameras: listOr(rule?.cameras, []).map(String).slice(0, MAX_CAMERAS),
  }));
}
