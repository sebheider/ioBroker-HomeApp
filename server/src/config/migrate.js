/**
 * Upgrades config files written by older versions of the app.
 *
 * The app started as a standalone server and later became an extension of ioBroker.web. Files of that time
 * may still carry sections that no longer exist:
 *   - `iobroker`: the network connection of the standalone server (mode, host, port, protocol, user,
 *     password …). Inside ioBroker.web the app uses the adapter object of web instead, so only the choice of
 *     the demo mode survives, as `demo`. Inside web the environment forced the live mode unless the mode was
 *     chosen by hand in the settings (listed in `userSet`), so only such a hand-picked demo mode stays.
 *   - `userSet`: the fields set by hand over the environment defaults of the standalone server.
 *   - `homeassistant`: the removed Home Assistant integration.
 * Files written before the setup assistant existed get a `setup` section: an installation that already has
 * rooms or devices counts as set up, so the assistant does not open by itself there.
 */
import { isObj } from '../util/object.js';

/** Sections of older versions that are dropped after their content was taken over. */
const OBSOLETE_SECTIONS = ['iobroker', 'userSet', 'homeassistant'];

/**
 * Upgrades a parsed config.json in place.
 *
 * @param {Record<string, unknown>} loaded
 * @returns {boolean} whether anything changed (the store then writes the file again)
 */
export function migrateConfig(loaded) {
  let changed = false;
  if (isObj(loaded.iobroker) && loaded.demo === undefined) {
    const chosenByHand = Array.isArray(loaded.userSet) && loaded.userSet.includes('iobroker.mode');
    loaded.demo = loaded.iobroker.mode === 'demo' && chosenByHand;
    changed = true;
  }
  const hasHome = ['rooms', 'devices'].some((key) => Array.isArray(loaded[key]) && loaded[key].length > 0);
  if (!isObj(loaded.setup) && hasHome) {
    loaded.setup = { completed: true, completedAt: null, systems: [] };
    changed = true;
  }
  for (const key of OBSOLETE_SECTIONS) {
    if (key in loaded) {
      delete loaded[key];
      changed = true;
    }
  }
  return changed;
}
