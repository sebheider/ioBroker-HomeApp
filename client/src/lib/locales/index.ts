/**
 * Registry of the languages of the frontend.
 *
 * All texts live outside of the code in the central catalogs of the repository, one folder per language:
 *   i18n/de/frontend.json   German
 *   i18n/en/frontend.json   English
 * (the server has its own `server.json` next to them). A catalog maps semantic keys such as
 * `settings.kiosk.minimumBrightness` to the text; placeholders are written `{name}`.
 *
 * Adding a language (e.g. French):
 *   1. copy i18n/en to i18n/fr and translate the values (keep keys and placeholders),
 *   2. import its frontend.json below and register it with its native name and default Intl locale,
 *   3. register it on the server as well (server/src/i18n/index.js).
 * The language selectors, the browser detection and the Intl formatting pick the new entry up; the tests
 * check that every catalog has the same keys and placeholders.
 */
import de from '../../../../i18n/de/frontend.json' with { type: 'json' };
import en from '../../../../i18n/en/frontend.json' with { type: 'json' };

/** Description of one supported language. */
export interface LocaleInfo {
  /** Name of the language in the language itself, as shown in the language selectors. */
  readonly nativeName: string;
  /** Intl locale used for dates and numbers when the browser offers no regional variant of the language. */
  readonly intl: string;
  /** All texts of the language by key. */
  readonly catalog: Readonly<Record<string, string>>;
}

/** All supported languages by ISO 639-1 code. */
export const LOCALES = {
  de: { nativeName: 'Deutsch', intl: 'de-DE', catalog: de },
  en: { nativeName: 'English', intl: 'en-GB', catalog: en },
} as const satisfies Record<string, LocaleInfo>;

/** Code of a supported language. */
export type Locale = keyof typeof LOCALES;

/** Language the app was written in; its catalog is the reference for the other languages. */
export const SOURCE_LOCALE: Locale = 'de';

/** Language used when the browser prefers none of the supported ones, and for keys a catalog lacks. */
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
