/**
 * Text helpers shared by several server modules (cleaning user input of the configuration, building
 * regular expressions from user-provided names).
 */

/**
 * `v` as text without surrounding whitespace and with at most `max` characters (null and undefined give '').
 * A localized text (see i18n/index.js) is rendered in the server language.
 *
 * @param {unknown} v
 * @param {number} max
 * @returns {string}
 */
export const trimText = (v, max) =>
  String(v ?? '')
    .trim()
    .slice(0, max);

/**
 * Escapes all characters with a special meaning in regular expressions.
 *
 * @param {unknown} s
 * @returns {string}
 */
export const escapeRegExp = (s) => String(s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
