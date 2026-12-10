/**
 * Helpers for plain objects (configuration sections, JSON from outside): type check and deep merge with
 * the defaults.
 */

/**
 * Truthy for plain objects: not null, not an array.
 *
 * @param {unknown} v
 */
export const isObj = (v) => v && typeof v === 'object' && !Array.isArray(v);

/**
 * Deep merge for plain objects; arrays and primitives of `extra` replace those of `base`.
 * Neither argument is modified: nested objects are copied along the merged paths.
 *
 * @param {object} base e.g. the default configuration
 * @param {object|null|undefined} extra values that win (e.g. the stored configuration)
 * @returns {object}
 */
export function merge(base, extra) {
  const out = { ...base };
  for (const [k, v] of Object.entries(extra || {})) {
    out[k] = isObj(v) && isObj(base[k]) ? merge(base[k], v) : v;
  }
  return out;
}
