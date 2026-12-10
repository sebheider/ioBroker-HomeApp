/**
 * Number helpers shared by several server modules: limiting configuration values to their allowed range
 * and rounding measured values before they are stored or sent to the browser.
 */

/**
 * Limits `v` to the range [min, max] (no type conversion: pass numbers).
 *
 * @param {number} v
 * @param {number} min
 * @param {number} max
 * @returns {number}
 */
export const clamp = (v, min, max) => Math.min(max, Math.max(min, v));

/**
 * Rounds to `digits` decimal places, e.g. round(21.456, 2) -> 21.46.
 *
 * @param {number} v
 * @param {number} [digits] default: one
 * @returns {number}
 */
export const round = (v, digits = 1) => Math.round(v * 10 ** digits) / 10 ** digits;

/**
 * Rounds to one decimal place; null stays null.
 *
 * @param {number|null} v
 * @returns {number|null}
 */
export const round1 = (v) => (v === null ? null : round(v));

/**
 * A number (or numeric text) limited to [min, max], e.g. a value of the configuration.
 *
 * @param {unknown} v
 * @param {number} min
 * @param {number} max
 * @param {number} fallback for missing (null, undefined, '') or non-numeric values
 * @returns {number}
 */
export const clampNumber = (v, min, max, fallback) => {
  const n = Number(v);
  return v === null || v === undefined || v === '' || !Number.isFinite(n) ? fallback : clamp(n, min, max);
};

/**
 * `v` if it is a finite number, otherwise null (numeric text does not count).
 *
 * @param {unknown} v
 * @returns {number|null}
 */
export const finiteOrNull = (v) => (typeof v === 'number' && Number.isFinite(v) ? v : null);
