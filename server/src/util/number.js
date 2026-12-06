/**
 * Number helpers shared by several server modules: limiting configuration values to their allowed range
 * and rounding measured values before they are stored or sent to the browser.
 */

/** Limits `v` to the range [min, max] (no type conversion: pass numbers). */
export const clamp = (v, min, max) => Math.min(max, Math.max(min, v));

/** Rounds to `digits` decimal places (default: one), e.g. round(21.456, 2) -> 21.46. */
export const round = (v, digits = 1) => Math.round(v * 10 ** digits) / 10 ** digits;

/** Rounds to one decimal place; null stays null. */
export const round1 = (v) => (v === null ? null : Math.round(v * 10) / 10);

/**
 * A number (or numeric text) limited to [min, max], e.g. a value of the configuration; `fallback` for
 * missing (null, undefined, '') or non-numeric values.
 */
export const clampNumber = (v, min, max, fallback) => {
  const n = Number(v);
  return v === null || v === undefined || v === '' || !Number.isFinite(n) ? fallback : Math.min(max, Math.max(min, n));
};

/** `v` if it is a finite number, otherwise null (numeric text does not count). */
export const finiteOrNull = (v) => (typeof v === 'number' && Number.isFinite(v) ? v : null);
