/**
 * Reading the waste collection calendar: download an iCalendar (ICS, RFC 5545) and parse it into pickups
 * `{date: 'YYYY-MM-DD', summary, description?, categories?, location?}`. Calendars name the kind of waste in
 * different properties, so every one that may hold it is kept (see kinds.js, `field`).
 *
 * Only what pickup calendars of disposal companies use is supported: all-day and timed events, simple
 * repeat rules, exceptions and cancelled events. Nested components (alarms, time zone definitions) are
 * skipped.
 */
import { LocalizedError } from '../i18n/index.js';
import { addDays, dayKey, dayStart } from './dates.js';

/** Upper bound for parsed pickups; protects memory against huge or endlessly repeating calendars. */
const MAX_EVENTS = 2000;
/** Safety cap for RRULE expansion steps (DAILY over ~270 years); the real bound is `until`. */
const MAX_RULE_STEPS = 100000;
/** Repeating events are expanded this many days ahead by default (two years). */
const DEFAULT_HORIZON_DAYS = 730;
/** Longest pickup name kept (also for description, categories and location). */
const MAX_SUMMARY_LENGTH = 120;
/** Properties besides SUMMARY that may name the kind of waste, and the pickup field each is stored in. */
const TEXT_PROPERTIES = { DESCRIPTION: 'description', CATEGORIES: 'categories', LOCATION: 'location' };
/** A calendar server that does not answer within this time counts as unreachable. */
const FETCH_TIMEOUT_MS = 20000;

/**
 * Unescapes an iCalendar TEXT value (RFC 5545 §3.3.11). Done in a single pass so that an escaped
 * backslash followed by "n" ("\\\\n") stays a backslash + "n" instead of becoming a line break.
 *
 * @param {string} v raw TEXT value
 */
const unescapeText = (v) => v.replace(/\\([nN,;\\])/g, (_, c) => (c === 'n' || c === 'N' ? '\n' : c));

/**
 * Calendar day of a DTSTART / EXDATE / UNTIL value. Dates (VALUE=DATE) and local / TZID times are taken as
 * written; UTC times ("…Z") are converted to the server's local day.
 *
 * @param {string} value date or date-time value, e.g. `20240105` or `20240105T060000Z`
 * @returns {string|null} 'YYYY-MM-DD'
 */
function parseDay(value) {
  const m = /^(\d{4})(\d{2})(\d{2})(?:T(\d{2})(\d{2})(\d{2})?(Z)?)?/.exec(String(value).trim());
  if (!m) {
    return null;
  }
  if (m[7]) {
    return dayKey(new Date(Date.UTC(+m[1], +m[2] - 1, +m[3], +m[4], +m[5], +(m[6] || 0))));
  }
  return `${m[1]}-${m[2]}-${m[3]}`;
}

/**
 * The `index`-th monthly repetition of `start`. RFC 5545: a monthly rule on the 31st skips months without
 * that day instead of overflowing into the next month (setMonth turns "Feb 31" into "Mar 3"), so `exists`
 * tells whether the month has the day at all.
 *
 * @param {string} start first day 'YYYY-MM-DD'
 * @param {number} index number of the repetition (0 = `start`)
 * @param {number} step interval of the rule in months
 * @returns {{day: string, exists: boolean}}
 */
function monthlyDay(start, index, step) {
  const d = dayStart(start);
  const dayOfMonth = d.getDate();
  d.setMonth(d.getMonth() + index * step);
  return { day: dayKey(d), exists: d.getDate() === dayOfMonth };
}

/**
 * Expands a simple RRULE (DAILY / WEEKLY / MONTHLY by date, INTERVAL, COUNT, UNTIL) into days.
 * Unsupported frequencies fall back to the start day only. Expansion always stops at `until`, so
 * rules that started years ago still reach the present (no fixed occurrence cap).
 *
 * @param {string} start first day 'YYYY-MM-DD'
 * @param {string} rule RRULE value
 * @param {string} until last day to expand to
 * @returns {string[]}
 */
function expandRule(start, rule, until) {
  const p = Object.fromEntries(
    rule
      .split(';')
      .map((kv) => kv.split('='))
      .map(([k, v]) => [k.toUpperCase(), v]),
  );
  const step = Math.max(1, Number(p.INTERVAL) || 1);
  const count = Number(p.COUNT) || Infinity;
  const end = p.UNTIL ? parseDay(p.UNTIL) : null;
  const unitDays = { DAILY: 1, WEEKLY: 7 }[p.FREQ];
  if (!unitDays && p.FREQ !== 'MONTHLY') {
    return [start];
  }
  const days = [];
  for (let i = 0; days.length < count && i < MAX_RULE_STEPS; i++) {
    const { day, exists } = unitDays ? { day: addDays(start, i * step * unitDays), exists: true } : monthlyDay(start, i, step);
    if (day > until || (exists && end && day > end)) {
      break;
    }
    if (exists) {
      days.push(day);
    }
  }
  return days;
}

/**
 * The days of a finished VEVENT (none for incomplete or cancelled events).
 *
 * @param {{start?: string|null, summary?: string, rrule?: string, status?: string, exdates: Set<string|null>}} event
 *   properties read by {@link readProperty}
 * @param {string} until last day to expand repeating events to ('YYYY-MM-DD')
 */
function eventDays(event, until) {
  if (!event.start || !event.summary || event.status === 'CANCELLED') {
    return [];
  }
  const days = event.rrule ? expandRule(event.start, event.rrule, until) : [event.start];
  return days.filter((day) => !event.exdates.has(day));
}

/**
 * Lines of an iCalendar text with folded continuation lines joined.
 *
 * @param {unknown} text iCalendar text
 */
const unfoldLines = (text) =>
  String(text || '')
    .replace(/\r\n?/g, '\n')
    .replace(/\n[ \t]/g, '')
    .split('\n');

/**
 * Parses an iCalendar text into pickups, sorted by date (equal dates by name). The same pickup on the
 * same day is listed once; when capping very large calendars the latest pickups are kept.
 *
 * @param {string} text
 * @param {{until?: string}} [opts] last day to expand repeating events to (default: two years ahead)
 * @returns {{date: string, summary: string}[]}
 */
export function parseIcs(text, { until = addDays(dayKey(new Date()), DEFAULT_HORIZON_DAYS) } = {}) {
  const pickups = [];
  const seen = new Set();
  let event = null;
  let depth = 0; // nesting of components inside the current VEVENT (VALARM)
  for (const line of unfoldLines(text)) {
    const colon = line.indexOf(':');
    if (colon < 0) {
      continue;
    }
    const name = line.slice(0, colon).split(';')[0].toUpperCase();
    const value = line.slice(colon + 1);
    const component = value.trim().toUpperCase();
    if (name === 'BEGIN') {
      if (component === 'VEVENT') {
        event = { exdates: new Set() };
      } else if (event) {
        depth++;
      }
    } else if (name === 'END') {
      if (event && depth) {
        depth--;
      } else if (event && component === 'VEVENT') {
        const texts = Object.fromEntries(Object.values(TEXT_PROPERTIES).flatMap((field) => (event[field] ? [[field, event[field]]] : [])));
        for (const date of eventDays(event, until)) {
          // two entries of a day are the same pickup only if all their texts match
          const key = JSON.stringify([date, event.summary, texts]);
          if (seen.has(key)) {
            continue;
          }
          seen.add(key);
          pickups.push({ date, summary: event.summary, ...texts });
        }
        event = null;
      }
    } else if (event && !depth) {
      readProperty(event, name, value);
    }
  }
  // Keep the latest pickups when capping: upcoming dates matter, very old history does not.
  return pickups.sort((a, b) => a.date.localeCompare(b.date) || a.summary.localeCompare(b.summary)).slice(-MAX_EVENTS);
}

/**
 * A TEXT value as one trimmed line of at most MAX_SUMMARY_LENGTH characters.
 *
 * @param {string} value raw TEXT value
 */
const textValue = (value) => unescapeText(value).replace(/\s+/g, ' ').trim().slice(0, MAX_SUMMARY_LENGTH);

/**
 * Stores one property of a VEVENT that matters for pickups.
 *
 * @param {{exdates: Set<string|null>} & Record<string, unknown>} event VEVENT being read
 * @param {string} name property name in upper case, without parameters (e.g. `DTSTART`)
 * @param {string} value raw property value
 */
function readProperty(event, name, value) {
  if (name === 'DTSTART') {
    event.start = parseDay(value);
  } else if (name === 'SUMMARY') {
    event.summary = unescapeText(value).trim().slice(0, MAX_SUMMARY_LENGTH);
  } else if (name in TEXT_PROPERTIES) {
    event[TEXT_PROPERTIES[name]] = textValue(value);
  } else if (name === 'RRULE') {
    event.rrule = value.trim();
  } else if (name === 'STATUS') {
    event.status = value.trim().toUpperCase();
  } else if (name === 'EXDATE') {
    for (const v of value.split(',')) {
      event.exdates.add(parseDay(v));
    }
  }
}

/**
 * Downloads a calendar address.
 *
 * @param {string} url http(s) address
 * @param {typeof fetch} [fetchImpl]
 * @returns {Promise<string>} the iCalendar text
 * @throws {Error} `HTTP <status>` for an error answer, network errors and timeouts as thrown by fetch
 * @throws {LocalizedError} `waste.notICalendar` if the answer is no calendar (e.g. a web page)
 */
export async function fetchIcs(url, fetchImpl = (...a) => fetch(...a)) {
  const res = await fetchImpl(url, { signal: AbortSignal.timeout(FETCH_TIMEOUT_MS), headers: { Accept: 'text/calendar, */*' } });
  if (!res.ok) {
    throw new Error(`HTTP ${res.status}`);
  }
  const text = await res.text();
  if (!/BEGIN:VCALENDAR/i.test(text)) {
    throw new LocalizedError('waste.notICalendar');
  }
  return text;
}
