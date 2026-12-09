/**
 * Internationalisation (i18n) of the frontend.
 *
 * Model
 * -----
 * - German is the source language: components call `t('Übersicht')` with the German text, which doubles as
 *   the key of the catalogs of the other languages (gettext style, see lib/locales/). A text without a
 *   translation falls back to German, so a missing entry never breaks the UI. Placeholders are written as
 *   `{name}` and filled from the values object: `t('{count} Lichter an', { count })`.
 * - Labels in data tables (device types, widget catalog …) stay German and are translated where they are
 *   rendered; the settings building blocks (`Field`, `Card`, `Switch` …) call `t()` on their props.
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
import { FALLBACK_LOCALE, LOCALES, isLocale, localeOfTag, type Locale } from './locales/index.ts';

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

/**
 * Translates a German source text into the current language and fills its `{placeholders}`.
 * Placeholders without a value stay visible as `{name}`.
 */
export function t(source: string, values: Record<string, string | number> = {}): string {
  const catalog: Readonly<Record<string, string>> | null = LOCALES[state.locale].catalog;
  const message = catalog?.[source] ?? source;
  return message.replace(/\{(\w+)\}/g, (match, key: string) => String(values[key] ?? match));
}