/**
 * Optional app modules the user can switch off in the settings (`config.modules`). A disabled module
 * disappears from the navigation and its API answers 404 (see routes/index.js); the effective configuration
 * drops what belongs to it (see config/effective.js).
 */

/** Ids of the modules that can be switched off. */
export const MODULES = ['weather', 'printer', 'spotify', 'mower'];

/**
 * `{weather: true, ...}` for every module; only an explicit `false` disables one (new modules start enabled).
 *
 * @param {unknown} [value] stored or submitted `modules` section
 * @returns {Record<string, boolean>}
 */
export function sanitizeModules(value) {
  const input = value && typeof value === 'object' && !Array.isArray(value) ? value : {};
  return Object.fromEntries(MODULES.map((id) => [id, input[id] !== false]));
}
