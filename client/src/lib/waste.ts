/**
 * Helpers for the waste collection calendar (data from the server, see server waste.js).
 */
import type { WasteDay } from './types';
import { t, intlLocale } from './i18n.ts';

/** 'YYYY-MM-DD' -> local midnight. */
const parseDay = (date: string) => {
  const [y, m, d] = date.split('-').map(Number);
  return new Date(y, m - 1, d);
};

/** Whole days from today (0 = today, 1 = tomorrow). */
export function daysUntil(date: string, now = new Date()): number {
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  return Math.round((parseDay(date).getTime() - today.getTime()) / 86_400_000);
}

/** "Heute", "Morgen", "Übermorgen", "Do" (within a week) or "Do, 12.11.". */
export function pickupDay(date: string, now = new Date()): string {
  const n = daysUntil(date, now);
  if (n === 0) return t('waste.today');
  if (n === 1) return t('common.tomorrow');
  if (n === 2) return t('waste.theDayAfterTomorrow');
  const d = parseDay(date);
  return d
    .toLocaleDateString(intlLocale(), n > 0 && n < 7 ? { weekday: 'short' } : { weekday: 'short', day: '2-digit', month: '2-digit' })
    .replace(/(\p{L})\.(?=,|$)/u, '$1');
}

/** Next pickup that is not over yet (today counts until `untilHour`), or null. */
export function nextPickup(days: WasteDay[], now = new Date(), untilHour = 12): WasteDay | null {
  return (
    days.find((d) => {
      const n = daysUntil(d.date, now);
      return n > 0 || (n === 0 && now.getHours() < untilHour);
    }) ?? null
  );
}

/** Text of a chip: "Morgen: Biotonne, Restmülltonne". */
export function pickupText(day: WasteDay, now = new Date()): string {
  return t('waste.dayItems', { day: pickupDay(day.date, now), items: day.items.map((i) => i.label).join(', ') });
}
