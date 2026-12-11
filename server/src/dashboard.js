/**
 * The freely designable start page (overview design "custom"): widgets placed in a grid of 12 columns.
 *
 *   customDashboard: {
 *     widgets: [{ id, type, x, y, w, h, options: { ... } }, ...]
 *   }
 *
 *   type     kind of widget (see WIDGET_TYPES; must match src-www/src/lib/widgets.ts)
 *   x, y     column (0 … 11) and row (0 …) of the top left cell
 *   w, h     width in columns and height in rows
 *   options  widget specific settings (title, text, device / room / camera ids, switches)
 *
 * It is saved with its own endpoint (PUT /api/dashboard -> ConfigStore#setDashboard), not with the settings
 * editor, so an open settings page can not overwrite a start page that was designed meanwhile. Everything
 * coming from the browser passes {@link sanitizeDashboard}.
 */

export const GRID_COLS = 12;
export const MAX_ROWS = 200;
export const MAX_HEIGHT = 24;
export const MAX_WIDGETS = 60;
export const WIDGET_TYPES = [
  'clock',
  'status',
  'weather',
  'weatherPart',
  'gauge',
  'energy',
  'energyPart',
  'security',
  'camera',
  'rooms',
  'room',
  'scenes',
  'lights',
  'devices',
  'text',
  'printer',
  'spotify',
  'waste',
  'ventilation',
  'kiosk',
  'extension',
  'webComponent',
];

/** Size of a widget placed without a valid size. */
const DEFAULT_WIDTH = 4;
const DEFAULT_HEIGHT = 3;
const MAX_ID_LENGTH = 60;
/** Limits of the widget options: number of options, text length, number and length of the ids of a list. */
const MAX_OPTIONS = 20;
const OPTION_KEY = /^[a-zA-Z]{1,30}$/;
const MAX_TEXT_LENGTH = 2000;
/** The settings of a web component are stored as JSON in the option `settings` and may be longer. */
const LONG_TEXT_OPTIONS = new Map([['settings', 8000]]);
const MAX_LIST_ITEMS = 100;
const MAX_LIST_ITEM_LENGTH = 120;

/**
 * `v` rounded to an integer within [min, max]; `fallback` for non-numeric values.
 *
 * @param {unknown} v value from the browser
 * @param {number} min smallest allowed value
 * @param {number} max largest allowed value
 * @param {number} fallback value used if `v` is not numeric
 * @returns {number} the clamped integer
 */
const int = (v, min, max, fallback) => {
  const n = Math.round(Number(v));
  return Number.isFinite(n) ? Math.min(max, Math.max(min, n)) : fallback;
};

/**
 * A list of distinct, non-empty ids (other entries are dropped).
 *
 * @param {unknown[]} list list from the browser
 * @returns {string[]} the cleaned ids
 */
const idList = (list) =>
  [...new Set(list.filter((x) => typeof x === 'string' && x).map((x) => x.slice(0, MAX_LIST_ITEM_LENGTH)))].slice(0, MAX_LIST_ITEMS);

/**
 * Widget settings: a few plain values (text, numbers, switches, lists of ids); everything else is dropped.
 *
 * @param {unknown} options widget options from the browser
 * @returns {Record<string, boolean|number|string|string[]>} the cleaned options
 */
function sanitizeOptions(options) {
  if (!options || typeof options !== 'object' || Array.isArray(options)) {
    return {};
  }
  const out = {};
  for (const [key, value] of Object.entries(options).slice(0, MAX_OPTIONS)) {
    if (!OPTION_KEY.test(key)) {
      continue;
    }
    if (typeof value === 'boolean') {
      out[key] = value;
    } else if (typeof value === 'number' && Number.isFinite(value)) {
      out[key] = value;
    } else if (typeof value === 'string') {
      out[key] = value.slice(0, LONG_TEXT_OPTIONS.get(key) ?? MAX_TEXT_LENGTH);
    } else if (Array.isArray(value)) {
      out[key] = idList(value);
    }
  }
  return out;
}

/**
 * Cleans one widget: size and position inside the grid, known options only.
 *
 * @param {unknown} w widget from the browser
 * @returns {object|null} the widget, or null for an unknown type
 */
export function sanitizeWidget(w) {
  if (!w || typeof w !== 'object' || !WIDGET_TYPES.includes(w.type)) {
    return null;
  }
  const width = int(w.w, 1, GRID_COLS, DEFAULT_WIDTH);
  return {
    id: typeof w.id === 'string' && w.id ? w.id.slice(0, MAX_ID_LENGTH) : '',
    type: w.type,
    x: int(w.x, 0, GRID_COLS - width, 0),
    y: int(w.y, 0, MAX_ROWS - 1, 0),
    w: width,
    h: int(w.h, 1, MAX_HEIGHT, DEFAULT_HEIGHT),
    options: sanitizeOptions(w.options),
  };
}

/**
 * Cleans the whole start page: known widget types only, positions inside the grid, unique ids (a widget
 * without an id is named after its type; duplicates get a `-2`, `-3` … suffix).
 *
 * @param {unknown} [d] start page from the browser or the config file
 * @returns {{widgets: object[]}}
 */
export function sanitizeDashboard(d = {}) {
  const list = Array.isArray(d?.widgets) ? d.widgets : [];
  const taken = new Set();
  const widgets = [];
  for (const raw of list) {
    if (widgets.length >= MAX_WIDGETS) {
      break;
    }
    const widget = sanitizeWidget(raw);
    if (!widget) {
      continue;
    }
    const base = widget.id || widget.type;
    let id = base;
    for (let i = 2; taken.has(id); i++) {
      id = `${base}-${i}`;
    }
    taken.add(id);
    widgets.push({ ...widget, id });
  }
  return { widgets };
}
