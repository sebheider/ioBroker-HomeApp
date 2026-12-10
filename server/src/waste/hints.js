/**
 * Pickups grouped by day and the reminder hints derived from them.
 *
 * A hint has the shape of the user-defined alerts (see alerts.js), so the browsers, the wall displays and
 * the push notifications treat it like any other notification. Its name and message are localized texts:
 * every browser renders them in its own language, a push notification in the server language. The kinds
 * of waste inside the message are the names of the user's calendar and stay as they are.
 */
import { listText, tr } from '../i18n/index.js';
import { DEFAULT_REMIND_FROM, DEFAULT_REMIND_UNTIL, toMinutes } from './config.js';
import { addDays, dayKey, dayStart } from './dates.js';
import { classify, compileRules } from './kinds.js';

const MINUTE_MS = 60 * 1000;

/**
 * Groups pickups by day; every kind appears once per day. Entries the user ignores are left out.
 *
 * @param {{date: string, summary: string}[]} events pickups, sorted by date
 * @param {string[]} [hidden] kind keys that are left out
 * @param {ReturnType<typeof compileRules>} [compiled] the user's assignment of entries to kinds
 * @returns {{date: string, items: {summary: string, key: string, label: string, color: string}[]}[]}
 */
export function groupByDay(events, hidden = [], compiled = compileRules()) {
  const days = new Map();
  for (const event of events) {
    const kind = classify(event, compiled);
    if (!kind || hidden.includes(kind.key)) {
      continue;
    }
    const items = days.get(event.date) ?? [];
    const { text, ...rest } = kind;
    if (!items.some((item) => item.key === kind.key)) {
      items.push({ summary: text, ...rest });
    }
    days.set(event.date, items);
  }
  return [...days].map(([date, items]) => ({ date, items }));
}

/**
 * The hint of one pickup day.
 *
 * @param {{date: string, items: object[]}} day
 * @param {'tomorrow'|'today'} when
 * @param {number} since start of the reminder window (ms)
 * @param {string} severity
 */
function wasteHint(day, when, since, severity) {
  const items = listText(day.items.map((item) => item.label));
  return {
    id: `waste:${day.date}`,
    name: tr('waste.alertName'),
    severity,
    message: when === 'tomorrow' ? tr('waste.pickupTomorrow', { items }) : tr('waste.pickupToday', { items }),
    value: null,
    since,
    view: null,
    room: null,
    requireAck: false,
    acked: false,
    ackedAt: null,
    cleared: false,
    clearedAt: null,
    source: 'waste',
    waste: { date: day.date, when, items: day.items },
  };
}

/**
 * Hints for `now`: on the evening before a pickup from `remindFrom` on, on the pickup day until
 * `remindUntil`. Both hints of a pickup share id and `since` (the opening of the reminder window on the
 * evening before), so a hint dismissed in the evening stays dismissed the next morning.
 *
 * @param {{date: string, items: object[]}[]} days pickup days (see {@link groupByDay})
 * @param {{remindFrom: string, remindUntil: string, severity: string}} cfg cleaned `waste` section
 * @param {Date} [now]
 * @returns {object[]} hints in the shape of the alerts
 */
export function wasteHints(days, cfg, now = new Date()) {
  const today = dayKey(now);
  const minutes = now.getHours() * 60 + now.getMinutes();
  const from = toMinutes(cfg.remindFrom) ?? toMinutes(DEFAULT_REMIND_FROM);
  const until = toMinutes(cfg.remindUntil) ?? toMinutes(DEFAULT_REMIND_UNTIL);
  const windowStart = (date) => dayStart(addDays(date, -1)).getTime() + from * MINUTE_MS;
  const pickup = (date) => days.find((d) => d.date === date);

  const hints = [];
  const tomorrow = pickup(addDays(today, 1));
  if (tomorrow && minutes >= from) {
    hints.push(wasteHint(tomorrow, 'tomorrow', windowStart(tomorrow.date), cfg.severity));
  }
  const todays = pickup(today);
  if (todays && minutes < until) {
    hints.push(wasteHint(todays, 'today', windowStart(todays.date), cfg.severity));
  }
  return hints;
}
