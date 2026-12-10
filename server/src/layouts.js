/**
 * Layout of the device pages "Lights", "Climate" and "Rooms": how their devices are grouped and ordered.
 *
 *   layouts: {
 *     lights:  { groupBy, groupOrder: [...], deviceOrder: [...], hidden: [...] },
 *     climate: { ... },
 *     rooms:   { ... }
 *   }
 *
 *   groupBy      'default' (built-in layout of the page), 'room', 'type' or 'none' (one list)
 *   groupOrder   group keys (room ids or type keys) in the wanted order; groups not listed follow
 *   deviceOrder  device ids in the wanted order; devices not listed follow in configuration order
 *   hidden       device ids that are not shown on this page
 *
 * Saved with the settings (config store); the browser arranges the pages, the server only cleans the input.
 */

export const LAYOUT_PAGES = ['lights', 'climate', 'rooms'];
export const GROUP_MODES = ['default', 'room', 'type', 'none'];

const MAX_ID_LENGTH = 120;
const MAX_GROUPS = 100;
const MAX_DEVICES = 500;

/**
 * A list of distinct, non-empty ids (other entries are dropped); no list gives an empty one.
 *
 * @param {unknown} v list from the browser
 * @param {number} [max] maximum number of ids (default: MAX_DEVICES)
 */
const ids = (v, max = MAX_DEVICES) =>
  Array.isArray(v) ? [...new Set(v.filter((x) => typeof x === 'string' && x).map((x) => x.slice(0, MAX_ID_LENGTH)))].slice(0, max) : [];

/**
 * Cleans the layout of one page.
 *
 * @param {unknown} [l]
 * @returns {{groupBy: string, groupOrder: string[], deviceOrder: string[], hidden: string[]}}
 */
export function sanitizeLayout(l = {}) {
  return {
    groupBy: GROUP_MODES.includes(l?.groupBy) ? l.groupBy : 'default',
    groupOrder: ids(l?.groupOrder, MAX_GROUPS),
    deviceOrder: ids(l?.deviceOrder),
    hidden: ids(l?.hidden),
  };
}

/**
 * Cleans the layouts of all pages (unknown pages are dropped, missing ones get the defaults).
 *
 * @param {unknown} [layouts]
 * @returns {Record<string, ReturnType<typeof sanitizeLayout>>}
 */
export function sanitizeLayouts(layouts = {}) {
  return Object.fromEntries(LAYOUT_PAGES.map((page) => [page, sanitizeLayout(layouts?.[page])]));
}
