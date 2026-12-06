/**
 * Where the configuration is stored: `<DATA_DIR>/config.json` (an adapter data directory in ioBroker).
 */
import path from 'node:path';

export const DATA_DIR = path.resolve(globalThis[Symbol.for('homeapp.dataDir')] || process.env.DATA_DIR || './data');
/** The stored configuration. */
export const CONFIG_FILE = path.join(DATA_DIR, 'config.json');
