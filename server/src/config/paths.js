/**
 * Where the app stores its files: `<DATA_DIR>/config.json`, and next to it the history, the alarms waiting
 * for their acknowledgement, the waste calendar and the external modules.
 *
 * DATA_DIR is the data directory of the adapter instance (iobroker-data/homeapp.<n>), handed over by
 * lib/web.js through a global symbol before the server modules are imported – the ES modules read it once
 * at import time. Tests and the development server set the same symbol; `./data` is only a last resort.
 */
import path from 'node:path';

/** Global symbol lib/web.js stores the data directory under. */
export const DATA_DIR_SYMBOL = Symbol.for('homeapp.dataDir');

/** Absolute data directory of the app. */
export const DATA_DIR = path.resolve(globalThis[DATA_DIR_SYMBOL] ?? './data');
/** The stored configuration. */
export const CONFIG_FILE = path.join(DATA_DIR, 'config.json');
