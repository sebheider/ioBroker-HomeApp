/**
 * Optional app modules the user can switch off in the settings (`config.modules`). A disabled module
 * disappears from the navigation and its API answers 404 (see api.js).
 */

/** Ids of the modules that can be switched off. */
export const MODULES = ['weather', 'printer', 'spotify', 'mower'];

/** `{weather: true, ...}` for every module; only an explicit `false` disables one (new modules start enabled). */
export function sanitizeModules(value) {
  const input = value && typeof value === 'object' && !Array.isArray(value) ? value : {};
  return Object.fromEntries(MODULES.map((id) => [id, input[id] !== false]));
}
