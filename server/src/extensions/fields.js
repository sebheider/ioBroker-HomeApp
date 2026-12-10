/**
 * Checks of single manifest fields. Every problem is thrown as an {@link ExtensionError}: a localized
 * error that names the offending field (e.g. `"settings[0].label"`) and reaches the admin who installs
 * the module (HTTP 400, or the error shown next to a broken module in the settings).
 */
import { LocalizedError } from '../i18n/index.js';

/** A problem of a module package or manifest; its text is shown to the admin. */
export class ExtensionError extends LocalizedError {
  /**
   * @param {string} key catalog key (`extensions.*`)
   * @param {Record<string, unknown>} [values] placeholder values, e.g. `{field, max}`
   */
  constructor(key, values = {}) {
    super(key, values, { status: 400 });
    this.name = 'ExtensionError';
  }
}

/**
 * Throws an {@link ExtensionError}.
 *
 * @param {string} key catalog key
 * @param {Record<string, unknown>} [values] placeholder values
 * @returns {never}
 */
export const fail = (key, values) => {
  throw new ExtensionError(key, values);
};

/**
 * Optional or required text field of the manifest, trimmed.
 *
 * @param {unknown} v value of the field
 * @param {string} field name of the field in error messages
 * @param {{max: number, required?: boolean}} opts longest allowed text; whether the field must be given
 * @returns {string} the trimmed text ('' for a missing optional field)
 */
export function text(v, field, { max, required = false } = {}) {
  if (v === undefined || v === null || v === '') {
    if (required) {
      fail('extensions.fieldMissing', { field });
    }
    return '';
  }
  if (typeof v !== 'string') {
    fail('extensions.fieldNotText', { field });
  }
  const s = v.trim();
  if (required && !s) {
    fail('extensions.fieldEmpty', { field });
  }
  if (s.length > max) {
    fail('extensions.fieldTooLong', { field, max });
  }
  return s;
}

/**
 * Optional number field.
 *
 * @param {unknown} v
 * @param {string} field
 * @returns {number|undefined} undefined if missing
 */
export function number(v, field) {
  if (v === undefined || v === null) {
    return undefined;
  }
  if (typeof v !== 'number' || !Number.isFinite(v)) {
    fail('extensions.fieldNotNumber', { field });
  }
  return v;
}

/**
 * Optional true/false field.
 *
 * @param {unknown} v
 * @param {string} field
 * @returns {boolean} false if missing
 */
export function bool(v, field) {
  if (v === undefined || v === null) {
    return false;
  }
  if (typeof v !== 'boolean') {
    fail('extensions.fieldNotBoolean', { field });
  }
  return v;
}

/**
 * Optional list field.
 *
 * @param {unknown} v
 * @param {string} field
 * @param {number} max most entries
 * @returns {unknown[]} [] if missing
 */
export function list(v, field, max) {
  if (v === undefined || v === null) {
    return [];
  }
  if (!Array.isArray(v)) {
    fail('extensions.fieldNotList', { field });
  }
  if (v.length > max) {
    fail('extensions.fieldTooManyEntries', { field, max });
  }
  return v;
}
