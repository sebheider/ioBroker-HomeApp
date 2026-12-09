/**
 * English server catalog: the area catalogs merged into one lookup table.
 *
 * The catalog is split by feature area so that each part stays small and close to the code it belongs to.
 * The same German source text may appear in several areas, but it must translate identically everywhere –
 * test/i18n.test.mjs checks that with {@link conflicts}.
 */
import cameras from './cameras.js';
import core from './core.js';
import demo from './demo.js';
import discovery from './discovery.js';
import extensions from './extensions.js';
import iobroker from './iobroker.js';
import kiosk from './kiosk.js';
import notifications from './notifications.js';
import printer from './printer.js';
import spotify from './spotify.js';
import ventilation from './ventilation.js';
import waste from './waste.js';
import weather from './weather.js';

/** The area catalogs by name (exported for the consistency test). */
export const AREAS = Object.freeze({ core, cameras, notifications, weather, printer, spotify, waste, ventilation, kiosk, discovery, extensions, iobroker, demo });

/**
 * Keys that two areas translate differently.
 * @returns {{key: string, areas: string[]}[]}
 */
export function conflicts() {
  const seen = new Map();
  const out = [];
  for (const [area, catalog] of Object.entries(AREAS)) {
    for (const [key, value] of Object.entries(catalog)) {
      const first = seen.get(key);
      if (!first) seen.set(key, { area, value });
      else if (first.value !== value) out.push({ key, areas: [first.area, area] });
    }
  }
  return out;
}

export default Object.freeze(Object.assign({}, ...Object.values(AREAS)));
