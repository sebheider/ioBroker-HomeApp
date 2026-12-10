/**
 * Internationalisation (i18n) of the frontend.
 *
 * Model
 * -----
 * - The code contains no texts, only keys: `t('settings.kiosk.minimumBrightness')`. The texts live in the
 *   central catalogs i18n/<language>/frontend.json (see lib/locales/). Placeholders are written as `{name}`
 *   and filled from the values object: `t('nav.lightsOn', { count })`.
 * - Labels in data tables (device types, widget catalog …) hold keys as well and are translated where they
 *   are rendered; the settings building blocks (`Field`, `Card`, `Switch` …) and the UI primitives
 *   (`PageHeader`, `Empty`, `StatTile` …) call `t()` on their text props themselves.
 * - Lookup order: the shown language -> English -> German -> the key itself (a missing entry stays visible
 *   instead of breaking the UI; the tests make sure no catalog lacks a key).
 * - Values that reach `t()` as German text instead of a key – defaults stored by older versions (a widget
 *   titled "Notiz") or texts of older servers – are still translated through the German catalog.
 *
 * Which language is shown
 * -----------------------
 * 1. the language chosen on this device (Settings → Display; stored in localStorage), unless "automatic",
 * 2. the default language of the app (Settings → General; from the server configuration), unless "automatic",
 * 3. the first supported language of the browser, else English.
 * The app default is cached locally, so the next start shows the right language before the server answered.
 *
 * Every request to the server carries the language (`Accept-Language`, see lib/api.ts; `?lang=` on the
 * WebSocket, see lib/store/connection.ts), so server messages arrive in the same language. When the language
 * changes, lib/store.ts reloads the server data and tells the push channel.
 */
import { useSyncExternalStore } from 'react';
import { FALLBACK_LOCALE, LOCALES, SOURCE_LOCALE, isLocale, localeOfTag, type Locale } from './locales/index.ts';

export { LOCALES, LOCALE_CODES, SOURCE_LOCALE, isLocale, type Locale } from './locales/index.ts';

/** A language choice: a fixed language or `auto` (decided by the next level, see the module comment). */
export type LocalePreference = Locale | 'auto';

/** localStorage key of the language chosen on this device (absent = automatic). */
const DEVICE_KEY = 'homeapp.locale';
/** localStorage key of the cached app default language (absent = automatic). */
const APP_KEY = 'homeapp.appLocale';

/** localStorage read that tolerates blocked storage (private mode, strict privacy settings). */
function readStorage(key: string): string | null {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}

/** localStorage write (`null` removes the key) that never throws; the value then only lives for this page. */
function writeStorage(key: string, value: string | null) {
  try {
    if (value === null) localStorage.removeItem(key);
    else localStorage.setItem(key, value);
  } catch {
    /* storage unavailable: the choice applies until the page is reloaded */
  }
}

/** Any stored or received value as a preference; everything unknown means automatic. */
const asPreference = (value: unknown): LocalePreference => (isLocale(value) ? value : 'auto');

/** Language tags the browser prefers, most preferred first. */
function browserTags(): readonly string[] {
  if (typeof navigator === 'undefined') return [];
  if (navigator.languages?.length) return navigator.languages;
  return navigator.language ? [navigator.language] : [];
}

/** The first supported language the browser prefers, else English. */
export function browserLocale(): Locale {
  for (const tag of browserTags()) {
    const locale = localeOfTag(tag);
    if (locale) return locale;
  }
  return FALLBACK_LOCALE;
}

/** Effective language for a device preference and an app default (see the module comment). */
export function resolveLocale(device: LocalePreference, app: LocalePreference, browser: Locale = browserLocale()): Locale {
  if (device !== 'auto') return device;
  if (app !== 'auto') return app;
  return browser;
}

/** Snapshot of the language state; replaced as a whole on every change (needed by useSyncExternalStore). */
interface LocaleState {
  /** Language shown right now. */
  readonly locale: Locale;
  /** Choice of this device. */
  readonly device: LocalePreference;
  /** Default language of the app. */
  readonly app: LocalePreference;
}

let state: LocaleState = (() => {
  const device = asPreference(readStorage(DEVICE_KEY));
  const app = asPreference(readStorage(APP_KEY));
  return { device, app, locale: resolveLocale(device, app) };
})();

const listeners = new Set<() => void>();

/** Mirrors the language to `<html lang>` (screen readers, hyphenation, spell checking). */
function applyDocumentLanguage() {
  if (typeof document !== 'undefined') document.documentElement.lang = state.locale;
}
applyDocumentLanguage();

/** Replaces the state if anything changed and notifies the subscribers. */
function commit(device: LocalePreference, app: LocalePreference) {
  const locale = resolveLocale(device, app);
  if (device === state.device && app === state.app && locale === state.locale) return;
  state = { device, app, locale };
  applyDocumentLanguage();
  listeners.forEach((listener) => listener());
}

/**
 * Subscribes to any change of the language state (shown language, device choice, app default).
 * @returns the unsubscribe function
 */
export function subscribeLocale(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** Language shown right now. */
export const getLocale = (): Locale => state.locale;

/** Language chosen on this device (`auto` = follow the app default / the browser). */
export const getLocalePreference = (): LocalePreference => state.device;

/** Default language of the app as last received from the server. */
export const getAppLocale = (): LocalePreference => state.app;

/** Chooses the language of this device and remembers it in this browser (`auto` forgets the choice). */
export function setLocalePreference(preference: LocalePreference) {
  const device = asPreference(preference);
  writeStorage(DEVICE_KEY, device === 'auto' ? null : device);
  commit(device, state.app);
}

/** Fixes the language of this device (shorthand of {@link setLocalePreference}). */
export const setLocale = (locale: Locale) => setLocalePreference(locale);

/**
 * Applies the default language of the app (`config.app.language`, called after every bootstrap) and caches
 * it, so the next start uses it before the server answered.
 */
export function setAppLocale(preference: unknown) {
  const app = asPreference(preference);
  writeStorage(APP_KEY, app === 'auto' ? null : app);
  commit(state.device, app);
}

/** Language shown right now; re-renders the component when it changes. */
export function useLocale(): Locale {
  return useSyncExternalStore(subscribeLocale, getLocale, () => FALLBACK_LOCALE);
}

/** Language chosen on this device; re-renders the component when it changes. */
export function useLocalePreference(): LocalePreference {
  return useSyncExternalStore(subscribeLocale, getLocalePreference, () => 'auto' as const);
}

/** Default language of the app; re-renders the component when it changes. */
export function useAppLocale(): LocalePreference {
  return useSyncExternalStore(subscribeLocale, getAppLocale, () => 'auto' as const);
}

/**
 * Intl locale for dates, times and numbers in the current language: the browser's regional variant of
 * that language if it offers one (`en-US`, `de-AT` …), else the default of the language (lib/locales/).
 */
export function intlLocale(locale: Locale = state.locale): string {
  for (const tag of browserTags()) if (tag.includes('-') && localeOfTag(tag) === locale) return tag;
  return LOCALES[locale].intl;
}

/** Key of each German text (built on first use): translates German values of older versions, see the module comment. */
let keyOfGermanText: Map<string, string> | null = null;

function legacyKey(text: string): string | undefined {
  if (!keyOfGermanText) keyOfGermanText = new Map(Object.entries(LOCALES[SOURCE_LOCALE].catalog).map(([key, value]) => [value, key]));
  return keyOfGermanText.get(text);
}

/** Text of `key` in `locale`, following the lookup order of the module comment; undefined if no catalog knows it. */
function lookup(locale: Locale, key: string): string | undefined {
  const own: Readonly<Record<string, string>> = LOCALES[locale].catalog;
  if (Object.hasOwn(own, key)) return own[key];
  for (const fallback of [FALLBACK_LOCALE, SOURCE_LOCALE]) {
    const catalog: Readonly<Record<string, string>> = LOCALES[fallback].catalog;
    if (Object.hasOwn(catalog, key)) return catalog[key];
  }
  const legacy = legacyKey(key);
  return legacy === undefined ? undefined : lookup(locale, legacy);
}

/** True if a catalog knows `key` (e.g. to tell keys from free text of the user). */
export const hasText = (key: string): boolean => lookup(state.locale, key) !== undefined;

/**
 * The text of `key` in the current language with its `{placeholders}` filled in. Placeholders without a
 * value stay visible as `{name}`; an unknown key is returned as it is.
 */
export function t(key: string, values: Record<string, string | number> = {}): string {
  const message = lookup(state.locale, key) ?? key;
  return message.replace(/\{(\w+)\}/g, (match, name: string) => String(values[name] ?? match));
}
