/**
 * Small helpers shared by several server modules. They live in util/ (number.js, text.js, object.js,
 * states.js, fs.js, timers.js); this file re-exports the ones it always offered.
 *
 * Kept as a stable compatibility entry point: older modules (and external code) import from here, so the
 * names below must not change. New code may import the specific util/ module directly.
 */
export { clamp, round } from './util/number.js';
export { escapeRegExp } from './util/text.js';
export { isOn, searchObjects } from './util/states.js';
