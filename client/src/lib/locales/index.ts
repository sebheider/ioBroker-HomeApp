/**
 * Registry of the languages of the frontend.
 *
 * German is the source language: the texts in the code are German and serve as the keys of the catalogs of
 * the other languages (gettext style). Each further language contributes one catalog file next to this one.
 *
 * Adding a language (e.g. French):
 *   1. create `fr.ts` with `const fr: Record<string, string> = { 'Übersicht': 'Aperçu', … }` (copy en.ts and
 *      translate the values; untranslated entries simply fall back to German),
 *   2. register it below with its native name and default Intl locale,
 *   3. add the same language on the server (server/src/i18n/) so its messages follow.
 * Everything else (language selectors, browser detection, Intl formatting) picks the new entry up.
 */
import en from './en.ts';

/** Description of one supported language. */
export interface LocaleInfo {
  /** Name of the language in the language itself, as shown in the language selectors. */
  readonly nativeName: string;
  /** Intl locale used for dates and numbers when the browser offers no regional variant of the language. */
  readonly intl: string;
  /** Translations (German source text -> text); null for the source language. */
  readonly catalog: Readonly<Record<string, string>> | null;
}

/** All supported languages by ISO 639-1 code, the source language first. */
export const LOCALES = {
  de: { nativeName: 'Deutsch', intl: 'de-DE', catalog: null },
  en: { nativeName: 'English', intl: 'en-GB', catalog: en },
} as const satisfies Record<string, LocaleInfo>;

/** Code of a supported language. */
export type Locale = keyof typeof LOCALES;

/** Language the texts of the code are written in. */
export const SOURCE_LOCALE: Locale = 'de';

/** Language used when the browser prefers none of the supported ones. */
export const FALLBACK_LOCALE: Locale = 'en';

/** Codes of all supported languages, in registry order. */
export const LOCALE_CODES = Object.keys(LOCALES) as Locale[];

/** Type guard for a supported language code. */
export const isLocale = (value: unknown): value is Locale => typeof value === 'string' && Object.hasOwn(LOCALES, value);

/** Maps a language tag (`de-AT`, `en_US`, `EN`) to a supported language; null for anything else. */
export function localeOfTag(tag: unknown): Locale | null {
  if (typeof tag !== 'string') return null;
  const base = tag.trim().toLowerCase().split(/[-_]/)[0];
  return isLocale(base) ? base : null;
}
