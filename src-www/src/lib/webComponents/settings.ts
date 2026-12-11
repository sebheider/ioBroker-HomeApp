/**
 * The settings of a placed web component: stored as JSON in the widget options (`settings`), typed for the
 * element with the helpers of `@iobroker/web-components` (numbers stay numbers, switches booleans, the rest
 * text), and the conditions `hidden` / `disabled` of the settings form.
 */
import {
  getDefaultSettings,
  getSettingTypes,
  toSettings,
  type WebComponentManifest,
  type WebComponentSettings,
} from '@iobroker/web-components';

/** Longest settings JSON a widget stores (the server keeps the same limit). */
export const MAX_SETTINGS_JSON = 8000;

/**
 * The stored values of a widget.
 *
 * @param json the option `settings` of the widget
 */
export function parseSettings(json: unknown): Record<string, unknown> {
  if (typeof json !== 'string' || !json) return {};
  try {
    const value = JSON.parse(json) as unknown;
    return value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

/**
 * The values as the settings form holds them: the defaults of the manifest, overlaid by the stored values.
 *
 * @param manifest the manifest of the component
 * @param stored the stored values
 */
export function formValues(manifest: WebComponentManifest, stored: Record<string, unknown>): Record<string, unknown> {
  return { ...getDefaultSettings(manifest), ...stored };
}

/**
 * The settings as the element gets them: typed by the setting types of the manifest.
 *
 * @param manifest the manifest of the component
 * @param stored the stored values
 */
export function elementSettings(manifest: WebComponentManifest, stored: Record<string, unknown>): WebComponentSettings {
  return toSettings(getSettingTypes(manifest), formValues(manifest, stored));
}

/**
 * Evaluates a condition of the manifest (`hidden`, `disabled`): a JS expression over `data`, the values of all
 * settings, as in JSON-Config. A broken expression counts as false.
 *
 * @param expression the expression, e.g. `data.type === "current"`
 * @param data the values of the settings
 */
export function condition(expression: string | undefined, data: Record<string, unknown>): boolean {
  if (!expression) return false;
  try {
    // the manifests come from the installed adapters, like their modules, which run in this page anyway
    return Boolean(new Function('data', `return (${expression});`)(data));
  } catch {
    return false;
  }
}
