/**
 * UV index: the WHO scale and the short forecasts of the weather page and the overview header. Pure
 * functions without runtime imports, so they can be tested directly (re-exported by lib/weather.ts).
 */
import type { WeatherData } from './api';

/** UV index scale (WHO): label, colour and short advice (both catalog keys). */
export function uvLevel(uv: number | null | undefined) {
  const v = uv ?? 0;
  if (v < 3) return { label: 'common.low2', color: '#34d399', advice: 'weather.noSunProtectionNeeded' };
  if (v < 6) return { label: 'weather.moderate', color: '#facc15', advice: 'weather.sunProtectionRecommendedAvoidMidday' };
  if (v < 8) return { label: 'common.high', color: '#fb923c', advice: 'weather.sunProtectionNeededCreamHat' };
  if (v < 11) return { label: 'weather.veryHigh', color: '#f43f5e', advice: 'weather.strongProtectionNeededLimitTime' };
  return { label: 'weather.extreme', color: '#a855f7', advice: 'weather.avoidBeingOutdoorsIfPossible' };
}

/** One hour of the internet forecast. */
export type HourlyEntry = WeatherData['hourly'][number];

/**
 * Hours of a UV forecast: the next `count` hours; once the sun is down (all values below 0.5), the
 * daylight hours of tomorrow instead of a row of zeros (`tomorrow` tells which one it is).
 */
export function uvChartHours(hourly: HourlyEntry[], tomorrowDay: WeatherData['daily'][number] | undefined, nowSec: number, count = 14) {
  const next = hourly.filter((h) => h.t > nowSec - 3600).slice(0, count);
  if (Math.max(0, ...next.map((h) => h.uv ?? 0)) < 0.5 && tomorrowDay) {
    const start = (tomorrowDay.sunrise ?? tomorrowDay.t + 6 * 3600) - 3600;
    const end = (tomorrowDay.sunset ?? tomorrowDay.t + 20 * 3600) + 3600;
    const day = hourly.filter((h) => h.t >= start && h.t <= end);
    if (day.length) return { shown: day.slice(0, count), tomorrow: true };
  }
  return { shown: next, tomorrow: false };
}

/**
 * Short UV forecast for compact displays: current value, the coming hours with sun (or those of tomorrow
 * after sunset; hours with a UV below 0.5 at both ends are left out) and their peak. Null without a UV forecast.
 */
export function uvOutlook(web: WeatherData | null | undefined, nowSec: number, count = 12) {
  if (!web || web.current.uv == null) return null;
  const hourly = web.hourly.filter((h) => h.uv != null);
  const { shown: hours, tomorrow } = uvChartHours(hourly, web.daily[1], nowSec, count);
  const sunny = (h: HourlyEntry) => (h.uv ?? 0) >= 0.5;
  const first = hours.findIndex(sunny);
  const shown = first < 0 ? [] : hours.slice(first, hours.length - [...hours].reverse().findIndex(sunny));
  const peak = shown.reduce<HourlyEntry | null>((m, h) => (!m || (h.uv ?? 0) > (m.uv ?? 0) ? h : m), null);
  return { now: web.current.uv, shown, tomorrow, peak };
}
