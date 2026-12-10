/**
 * The manifest of an external module (module.json, schema version 1, see docs/MODULES.md and
 * docs/module.schema.json) and the values of its settings.
 *
 * {@link validateManifest} checks an uploaded or installed manifest field by field and returns its clean
 * form; every problem is an ExtensionError naming the field. {@link sanitizeExtensionSettings} cleans the
 * values the admin stored for the setting slots of a module (config.json → `extensions`).
 */
import { isObj } from '../util/object.js';
import { bool, fail, list, number, text } from './fields.js';
import { MAX_PATH, extOf, safePath } from './paths.js';

export const MANIFEST_VERSION = 1;
export const MANIFEST_FILE = 'module.json';

const MAX_SETTINGS = 30;
const MAX_CARDS = 40;
const MAX_OPTIONS = 30;
const MAX_ID = 40;
const MAX_KEY = 40;
const MAX_LABEL = 60;
const MAX_DESCRIPTION = 200;
const MAX_TEXT_VALUE = 200;
const MAX_UNIT = 12;
const MAX_DECIMALS = 4;
const MAX_CARD_TEXT = 1000;
const MAX_CONFIRM = 120;
/** Widget size in grid cells: [width 1–12, height 1–24]; default [4, 3]. */
const MAX_WIDGET_WIDTH = 12;
const MAX_WIDGET_HEIGHT = 24;
const DEFAULT_WIDGET_SIZE = [4, 3];

/** Ids that would be confusing next to the pages and built-in modules of the app. */
const RESERVED_IDS = new Set([
  'home',
  'weather',
  'rooms',
  'lights',
  'climate',
  'energy',
  'cameras',
  'spotify',
  'printer',
  'mower',
  'radar',
  'settings',
  'modules',
  'module',
  'extensions',
  'extension',
  'homeapp',
  'api',
  'demo',
  'iobroker',
  'kiosk',
]);

export const SETTING_TYPES = ['datapoint', 'text', 'number', 'boolean', 'select'];
export const CARD_TYPES = ['value', 'switch', 'slider', 'button', 'text'];

/**
 * The field must be an object.
 *
 * @param {unknown} v value of the field
 * @param {string} field name of the field (for the error)
 * @returns {Record<string, unknown>} the value
 */
function object(v, field) {
  if (!isObj(v)) {
    fail('extensions.fieldNotObject', { field });
  }
  return v;
}

/**
 * The field must be one of `values`.
 *
 * @param {unknown} v value of the field
 * @param {string} field name of the field (for the error)
 * @param {string[]} values allowed values
 * @returns {string} the value
 */
function oneOf(v, field, values) {
  if (!values.includes(v)) {
    fail('extensions.fieldNotOneOf', { field, values: values.join(', ') });
  }
  return v;
}

/**
 * Path of an HTML entry file of the package.
 *
 * @param {unknown} v value of the field
 * @param {string} field name of the field (for the error)
 * @param {Set<string>} [files] files of the package; the entry must exist in it
 * @returns {string} the clean relative path
 */
function entryPath(v, field, files) {
  const raw = text(v, field, { max: MAX_PATH, required: true });
  const rel = safePath(raw);
  if (!rel) {
    fail('extensions.entryNotRelative', { field });
  }
  if (extOf(rel) !== '.html') {
    fail('extensions.entryNotHtml', { field });
  }
  if (files && !files.has(rel)) {
    fail('extensions.entryMissing', { field, file: rel });
  }
  return rel;
}

/**
 * Range and default of a number setting.
 *
 * @param {Record<string, unknown>} s the setting from the manifest
 * @param {string} field name of the setting (for the error)
 * @returns {{default: number|null, unit: string, min?: number, max?: number, step?: number}} the clean fields
 */
function numberSetting(s, field) {
  const min = number(s.min, `${field}.min`);
  const max = number(s.max, `${field}.max`);
  if (min !== undefined && max !== undefined && min > max) {
    fail('extensions.minGreaterThanMax', { field });
  }
  const step = number(s.step, `${field}.step`);
  if (step !== undefined && step <= 0) {
    fail('extensions.fieldNotPositive', { field: `${field}.step` });
  }
  const def = number(s.default, `${field}.default`);
  if (def !== undefined && ((min !== undefined && def < min) || (max !== undefined && def > max))) {
    fail('extensions.defaultOutOfRange', { field: `${field}.default` });
  }
  const out = { default: def ?? null, unit: text(s.unit, `${field}.unit`, { max: MAX_UNIT }) };
  if (min !== undefined) {
    out.min = min;
  }
  if (max !== undefined) {
    out.max = max;
  }
  if (step !== undefined) {
    out.step = step;
  }
  return out;
}

/**
 * Choices and default of a select setting (the default is the first choice unless given).
 *
 * @param {Record<string, unknown>} s the setting from the manifest
 * @param {string} field name of the setting (for the error)
 * @returns {{options: Array<{value: string, label: string}>, default: unknown}} the clean fields
 */
function selectSetting(s, field) {
  const options = list(s.options, `${field}.options`, MAX_OPTIONS).map((o, j) => {
    if (!isObj(o)) {
      fail('extensions.optionNotObject', { field: `${field}.options[${j}]` });
    }
    return {
      value: text(o.value, `${field}.options[${j}].value`, { max: MAX_LABEL, required: true }),
      label: text(o.label, `${field}.options[${j}].label`, { max: MAX_LABEL, required: true }),
    };
  });
  if (!options.length) {
    fail('extensions.optionsEmpty', { field: `${field}.options` });
  }
  if (new Set(options.map((o) => o.value)).size !== options.length) {
    fail('extensions.optionsDuplicate', { field: `${field}.options` });
  }
  const def = s.default === undefined ? options[0].value : s.default;
  if (!options.some((o) => o.value === def)) {
    fail('extensions.defaultNotAnOption', { field: `${field}.default` });
  }
  return { options, default: def };
}

/**
 * One setting slot that the admin fills in (datapoint mapping, text, number, switch, choice).
 *
 * @param {unknown} s the setting from the manifest
 * @param {number} i index of the setting in `settings`
 * @param {Set<string>} keys keys of the settings checked so far (the key is added)
 * @returns {object} the clean setting
 */
function validateSetting(s, i, keys) {
  const field = `settings[${i}]`;
  object(s, field);
  const key = text(s.key, `${field}.key`, { max: MAX_KEY, required: true });
  if (!/^[a-zA-Z][a-zA-Z0-9_]*$/.test(key)) {
    fail('extensions.settingKeyInvalid', { field: `${field}.key` });
  }
  if (keys.has(key)) {
    fail('extensions.settingKeyDuplicate', { field: `${field}.key`, key });
  }
  keys.add(key);
  const type = oneOf(s.type, `${field}.type`, SETTING_TYPES);
  const out = {
    key,
    type,
    label: text(s.label, `${field}.label`, { max: MAX_LABEL, required: true }),
    description: text(s.description, `${field}.description`, { max: MAX_DESCRIPTION }),
    required: bool(s.required, `${field}.required`),
  };
  if (type === 'datapoint') {
    out.write = bool(s.write, `${field}.write`);
  }
  if (type === 'text') {
    out.default = text(s.default, `${field}.default`, { max: MAX_TEXT_VALUE });
  }
  if (type === 'boolean') {
    out.default = bool(s.default, `${field}.default`);
  }
  if (type === 'number') {
    Object.assign(out, numberSetting(s, field));
  }
  if (type === 'select') {
    Object.assign(out, selectSetting(s, field));
  }
  return out;
}

/**
 * Unit and decimals of a value card.
 *
 * @param {Record<string, unknown>} c the card from the manifest
 * @param {string} field name of the card (for the error)
 * @returns {{unit: string, decimals?: number}} the clean fields
 */
function valueCard(c, field) {
  const out = { unit: text(c.unit, `${field}.unit`, { max: MAX_UNIT }) };
  const decimals = number(c.decimals, `${field}.decimals`);
  if (decimals !== undefined) {
    if (!Number.isInteger(decimals) || decimals < 0 || decimals > MAX_DECIMALS) {
      fail('extensions.decimalsInvalid', { field: `${field}.decimals`, max: MAX_DECIMALS });
    }
    out.decimals = decimals;
  }
  return out;
}

/**
 * Range, step and unit of a slider card (default 0–100 in steps of 1).
 *
 * @param {Record<string, unknown>} c the card from the manifest
 * @param {string} field name of the card (for the error)
 * @returns {{min: number, max: number, step: number, unit: string}} the clean fields
 */
function sliderCard(c, field) {
  const min = number(c.min, `${field}.min`) ?? 0;
  const max = number(c.max, `${field}.max`) ?? 100;
  const step = number(c.step, `${field}.step`) ?? 1;
  if (min >= max) {
    fail('extensions.minNotLessThanMax', { field });
  }
  if (step <= 0) {
    fail('extensions.fieldNotPositive', { field: `${field}.step` });
  }
  return { min, max, step, unit: text(c.unit, `${field}.unit`, { max: MAX_UNIT }) };
}

/**
 * Value written by a button card and its optional confirmation question.
 *
 * @param {Record<string, unknown>} c the card from the manifest
 * @param {string} field name of the card (for the error)
 * @returns {{value: string|number|boolean, confirm: string}} the clean fields
 */
function buttonCard(c, field) {
  const valid = ['string', 'number', 'boolean'].includes(typeof c.value) && (typeof c.value !== 'number' || Number.isFinite(c.value));
  if (!valid) {
    fail('extensions.buttonValueInvalid', { field: `${field}.value` });
  }
  if (typeof c.value === 'string' && c.value.length > MAX_TEXT_VALUE) {
    fail('extensions.fieldTooLong', { field: `${field}.value`, max: MAX_TEXT_VALUE });
  }
  return { value: c.value, confirm: text(c.confirm, `${field}.confirm`, { max: MAX_CONFIRM }) };
}

/**
 * One ready-made card of a page or widget; datapoints are referenced by their setting key.
 *
 * @param {unknown} c the card from the manifest
 * @param {string} field name of the card (for the error)
 * @param {Map<string, {write?: boolean}>} datapoints datapoint settings of the module by key
 * @returns {object} the clean card
 */
function validateCard(c, field, datapoints) {
  object(c, field);
  const type = oneOf(c.type, `${field}.type`, CARD_TYPES);
  const out = { type, label: text(c.label, `${field}.label`, { max: MAX_LABEL }) };
  if (type === 'text') {
    return { ...out, text: text(c.text, `${field}.text`, { max: MAX_CARD_TEXT, required: true }) };
  }
  const key = text(c.datapoint, `${field}.datapoint`, { max: MAX_KEY, required: true });
  const setting = datapoints.get(key);
  if (!setting) {
    fail('extensions.cardDatapointUnknown', { field: `${field}.datapoint`, key });
  }
  // every card but a value card writes its datapoint
  if (type !== 'value' && !setting.write) {
    fail('extensions.cardDatapointNotWritable', { field, key });
  }
  out.datapoint = key;
  if (type === 'value') {
    Object.assign(out, valueCard(c, field));
  }
  if (type === 'slider') {
    Object.assign(out, sliderCard(c, field));
  }
  if (type === 'button') {
    Object.assign(out, buttonCard(c, field));
  }
  return out;
}

/**
 * Size of a widget in grid cells.
 *
 * @param {unknown} [size] `[width, height]` from the manifest (default [4, 3])
 * @returns {[number, number]} width and height
 */
function widgetSize(size = DEFAULT_WIDGET_SIZE) {
  const inRange = (v, max) => Number.isInteger(v) && v >= 1 && v <= max;
  if (!Array.isArray(size) || size.length !== 2 || !inRange(size[0], MAX_WIDGET_WIDTH) || !inRange(size[1], MAX_WIDGET_HEIGHT)) {
    fail('extensions.widgetSizeInvalid', { maxWidth: MAX_WIDGET_WIDTH, maxHeight: MAX_WIDGET_HEIGHT });
  }
  return [size[0], size[1]];
}

/**
 * Page (own entry in the navigation) or widget (start page): either an HTML entry or cards.
 *
 * @param {unknown} p the page or widget from the manifest
 * @param {'page'|'widget'} where which part it is (field name for the error)
 * @param {Map<string, {write?: boolean}>} datapoints datapoint settings of the module by key
 * @param {Set<string>} [files] files of the package; entries must exist in it
 * @returns {object|null} the clean part, null if it is missing
 */
function validatePart(p, where, datapoints, files) {
  if (p === undefined || p === null) {
    return null;
  }
  object(p, where);
  const hasEntry = p.entry !== undefined;
  if (hasEntry === (p.cards !== undefined)) {
    fail('extensions.entryOrCards', { field: where });
  }
  const out = {};
  if (where === 'page') {
    out.title = text(p.title, `${where}.title`, { max: 40 });
  }
  if (where === 'widget') {
    out.size = widgetSize(p.size);
  }
  if (hasEntry) {
    out.entry = entryPath(p.entry, `${where}.entry`, files);
  } else {
    const cards = list(p.cards, `${where}.cards`, MAX_CARDS);
    if (!cards.length) {
      fail('extensions.cardsEmpty', { field: `${where}.cards` });
    }
    out.cards = cards.map((c, i) => validateCard(c, `${where}.cards[${i}]`, datapoints));
  }
  return out;
}

/**
 * Checks a manifest against schema version 1 and returns its clean form (unknown fields dropped).
 *
 * @param {unknown} input parsed module.json
 * @param {Set<string>} [files] files of the package; entries must exist in it
 * @returns {object} the clean manifest
 * @throws {import('./fields.js').ExtensionError} naming the offending field
 */
export function validateManifest(input, files) {
  if (!isObj(input)) {
    fail('extensions.manifestNotObject');
  }
  if (input.manifestVersion !== MANIFEST_VERSION) {
    fail('extensions.manifestVersionUnsupported', { version: MANIFEST_VERSION });
  }
  const id = text(input.id, 'id', { max: MAX_ID, required: true });
  if (!/^[a-z][a-z0-9-]*[a-z0-9]$/.test(id)) {
    fail('extensions.idInvalid', { max: MAX_ID });
  }
  if (RESERVED_IDS.has(id)) {
    fail('extensions.idReserved', { id });
  }
  const version = text(input.version, 'version', { max: 40, required: true });
  if (!/^\d+\.\d+\.\d+(?:[-+][0-9A-Za-z.-]+)?$/.test(version)) {
    fail('extensions.versionInvalid');
  }
  const homepage = text(input.homepage, 'homepage', { max: 200 });
  if (homepage && !/^https?:\/\/[^\s]+$/i.test(homepage)) {
    fail('extensions.homepageInvalid');
  }
  const icon = text(input.icon, 'icon', { max: 30 }) || 'puzzle';
  if (!/^[a-zA-Z]+$/.test(icon)) {
    fail('extensions.iconInvalid');
  }
  const keys = new Set();
  const settings = list(input.settings, 'settings', MAX_SETTINGS).map((s, i) => validateSetting(s, i, keys));
  const datapoints = new Map(settings.filter((s) => s.type === 'datapoint').map((s) => [s.key, s]));
  const page = validatePart(input.page, 'page', datapoints, files);
  const widget = validatePart(input.widget, 'widget', datapoints, files);
  if (!page && !widget) {
    fail('extensions.pageOrWidgetMissing');
  }
  return {
    manifestVersion: MANIFEST_VERSION,
    id,
    name: text(input.name, 'name', { max: 40, required: true }),
    version,
    description: text(input.description, 'description', { max: 300 }),
    author: text(input.author, 'author', { max: 80 }),
    homepage,
    icon,
    settings,
    page,
    widget,
  };
}

/**
 * A number from a number or numeric text, otherwise NaN.
 *
 * @param {unknown} v stored value
 * @returns {number} the number or NaN
 */
const toNumber = (v) => (typeof v === 'number' ? v : typeof v === 'string' && v.trim() !== '' ? Number(v) : NaN);

/**
 * Values of the setting slots of one module: wrong types fall back to the manifest default, numbers are
 * limited to their range, unknown keys are dropped.
 *
 * @param {{settings: object[]}} manifest clean manifest
 * @param {unknown} input stored values
 * @returns {Record<string, unknown>}
 */
export function sanitizeExtensionSettings(manifest, input) {
  const src = isObj(input) ? input : {};
  const out = {};
  for (const s of manifest.settings) {
    const v = src[s.key];
    if (s.type === 'datapoint') {
      out[s.key] = typeof v === 'string' ? v.trim().slice(0, MAX_TEXT_VALUE) : '';
    } else if (s.type === 'text') {
      out[s.key] = typeof v === 'string' ? v.slice(0, MAX_TEXT_VALUE) : s.default;
    } else if (s.type === 'boolean') {
      out[s.key] = typeof v === 'boolean' ? v : s.default;
    } else if (s.type === 'select') {
      out[s.key] = s.options.some((o) => o.value === v) ? v : s.default;
    } else {
      const n = toNumber(v);
      out[s.key] = Number.isFinite(n) ? Math.min(s.max ?? Infinity, Math.max(s.min ?? -Infinity, n)) : s.default;
    }
  }
  return out;
}
