/**
 * Sample calendar of the demo mode (shown while the demo runs without an own calendar address). The
 * names of the pickups are worded in the server language, like the rest of the demo installation.
 */
import { getServerLocale, translate } from '../i18n/index.js';
import { addDays, dayKey } from './dates.js';

/** Length of the sample calendar in days, starting today. */
const DEMO_DAYS = 70;

/** The pickups of the sample calendar: name, rhythm in days and the first day (offset from today). */
const DEMO_SCHEDULE = [
  { key: 'demo.wasteOrganic', every: 7, first: 1 },
  { key: 'demo.wasteResidual', every: 14, first: 1 },
  { key: 'demo.wastePaper', every: 28, first: 9 },
  { key: 'demo.wasteRecycling', every: 28, first: 16 },
];

/**
 * Sample calendar for the demo mode, relative to today: organic waste weekly and residual waste every
 * other week (both tomorrow first, so the demo shows a hint in the evening), paper and recycling monthly.
 *
 * @param {Date} [now]
 * @returns {{date: string, summary: string}[]} pickups sorted by date
 */
export function demoWasteEvents(now = new Date()) {
  const locale = getServerLocale();
  const schedule = DEMO_SCHEDULE.map((entry) => ({ ...entry, summary: translate(locale, entry.key) }));
  const today = dayKey(now);
  const events = [];
  for (let day = 0; day < DEMO_DAYS; day++) {
    const date = addDays(today, day);
    for (const { every, first, summary } of schedule) {
      if (day % every === first) {
        events.push({ date, summary });
      }
    }
  }
  return events;
}
