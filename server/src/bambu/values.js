/**
 * Lenient readers for the values of a Bambu Lab report: the printers send numbers as numbers or as text,
 * and newer firmware packs the actual and the target temperature into one number.
 */

/**
 * A number from a report value.
 *
 * @param {unknown} v number or numeric text
 * @returns {number|null} null for anything else (empty text, booleans, non-numeric text)
 */
export const num = (v) => {
  if (v === null || v === undefined || v === '' || typeof v === 'boolean') {
    return null;
  }
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
};

/**
 * A packed temperature: the low 16 bits are the actual, the high 16 bits the target value.
 *
 * @param {unknown} v
 * @returns {{actual: number, target: number}|null}
 */
export const unpack = (v) => {
  const n = num(v);
  return n === null ? null : { actual: n & 0xffff, target: (n >> 16) & 0xffff };
};
