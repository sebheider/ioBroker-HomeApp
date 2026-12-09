/**
 * Configuration of the app.
 *
 * The configuration lives in `<DATA_DIR>/config.json` (the data directory of the adapter instance, so it
 * survives adapter updates). Three views of it exist:
 *   - `raw`       what is stored in the file,
 *   - `effective` raw + the sample installation in demo mode; used by the app. It is computed once and
 *                 cached until the file or the server language changes – treat it as read-only,
 *   - `publicConfig()` / `editableConfig()`  effective / stored values without any secret, for the browser.
 *
 * Modules (this file only re-exports their public API):
 *   config/paths.js      DATA_DIR and the config file
 *   config/defaults.js   default configuration, allowed values of the app settings
 *   config/migrate.js    upgrades config files written by older versions
 *   config/effective.js  effective configuration, state ids, masked secrets
 *   config/store.js      ConfigStore: load, persist, update
 */
export { DATA_DIR } from './config/paths.js';
export { POPUP_POSITIONS, POPUP_SIZES, refreshSeconds } from './config/defaults.js';
export { ConfigStore } from './config/store.js';
