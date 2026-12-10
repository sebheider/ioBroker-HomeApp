/**
 * Server-side internationalisation (i18n).
 *
 * Design
 * ------
 * - The code contains no texts, only keys such as `api.unknownDatapoint`. The texts live in the central
 *   catalogs of the repository, one folder per language: i18n/de/server.json, i18n/en/server.json (the
 *   frontend has its own frontend.json next to them). Placeholders are written `{name}` and filled from a
 *   values object; a value may itself be a localized text and is rendered in the same language.
 * - Lookup order: the requested language -> English -> German -> the key itself (an unknown key stays
 *   visible instead of breaking anything; the tests make sure every catalog has every key). A message of a
 *   third-party error that is no key at all therefore passes through unchanged.
 * - Texts that end up in an HTTP response or a WebSocket push are NOT rendered when they are created:
 *   {@link tr} returns an {@link I18nText}, a small value object that is rendered in the language of the
 *   receiver while it is serialized (see {@link stringifyLocalized}, {@link localizeResponses} and the
 *   WebSocket broadcast in app/live.js). One alert object can therefore reach one browser in German and
 *   another one in English.
 * - Where no receiver language is known (push notifications to phones, string concatenation in the code) a
 *   text is rendered in the *server language*: the app's default language from the settings, otherwise the
 *   ioBroker system language (see {@link resolveServerLocale}).
 * - Errors that may reach the user are {@link LocalizedError}s: their `message` is English (log output follows
 *   the ioBroker convention), their `text` property is the localized {@link I18nText} for the receiver.
 *
 * Adding a language
 * -----------------
 * 1. Copy i18n/en to i18n/<code> and translate the values (keep keys and placeholders).
 * 2. Add `<code>` to {@link LOCALES} and its Intl locale to {@link INTL_TAGS}.
 * 3. Register the language in the frontend as well (src-www/src/lib/locales/index.ts).
 */
import fs from 'node:fs';

/**
 * Folder of the catalogs of a language (repository root, see the module comment).
 *
 * @param {string} locale supported locale (`de`, `en`)
 * @returns {URL} the folder
 */
const catalogDir = (locale) => new URL(`../../../i18n/${locale}/`, import.meta.url);

/**
 * Catalog of a language: `server.json`, merged with optional area files `server.<area>.json` of the same
 * folder (a large catalog may be split; a key must appear in only one file).
 *
 * @param {string} locale supported locale (`de`, `en`)
 * @returns {Readonly<Record<string, string>>} key -> text
 */
function loadCatalog(locale) {
  const dir = catalogDir(locale);
  const files = fs
    .readdirSync(dir)
    .filter((name) => /^server(\.[\w-]+)?\.json$/.test(name))
    .sort();
  const catalog = {};
  for (const name of files) {
    for (const [key, text] of Object.entries(JSON.parse(fs.readFileSync(new URL(name, dir), 'utf8')))) {
      if (Object.hasOwn(catalog, key)) {
        throw new Error(`i18n/${locale}/${name}: key "${key}" is defined twice`);
      }
      catalog[key] = text;
    }
  }
  return Object.freeze(catalog);
}

/** Languages the server can render. */
export const LOCALES = Object.freeze(['de', 'en']);
/** Language the app was written in; used when no language hint is known at all. */
export const SOURCE_LOCALE = 'de';
/** Language used when the ioBroker system language is set but not supported, and for keys a catalog lacks. */
export const FALLBACK_LOCALE = 'en';
/** Values of the app setting `app.language`: a fixed language or `auto` (follow the browser / the system). */
export const LANGUAGE_SETTINGS = Object.freeze(['auto', ...LOCALES]);

/** Intl locale per language, used for dates, times and numbers inside server-rendered texts. */
export const INTL_TAGS = Object.freeze({ de: 'de-DE', en: 'en-GB' });

/** Catalog per language: key -> text (exported for the consistency tests). */
export const CATALOGS = Object.freeze(Object.fromEntries(LOCALES.map((locale) => [locale, loadCatalog(locale)])));

/* ------------------------------------------------------------------ locale helpers */

/**
 * Maps a language tag or code (`de`, `de-AT`, `en_US`, `EN`) to a supported locale.
 *
 * @param {unknown} value
 * @returns {'de'|'en'|null} the supported locale, or null for anything unknown
 */
export function normalizeLocale(value) {
  if (typeof value !== 'string') {
    return null;
  }
  const base = value.trim().toLowerCase().split(/[-_.]/)[0];
  return LOCALES.includes(base) ? base : null;
}

/**
 * Intl locale tag of a supported locale (falls back to the source language).
 *
 * @param {unknown} locale language tag or code
 * @returns {string} the Intl locale tag (`de-DE`, `en-GB`)
 */
export const intlTag = (locale) => INTL_TAGS[normalizeLocale(locale) ?? SOURCE_LOCALE];

/**
 * Picks the best supported locale of an `Accept-Language` header (`de-DE,de;q=0.9,en;q=0.8`).
 * Entries are ranked by their quality value, ties keep the order of the header; `*` and unsupported
 * languages are skipped.
 *
 * @param {string|undefined} header
 * @param {string} [fallback] locale when the header names no supported language
 */
export function negotiate(header, fallback = getServerLocale()) {
  if (typeof header !== 'string' || !header.trim()) {
    return fallback;
  }
  const ranked = header
    .split(',')
    .map((part, index) => {
      const [tag, ...params] = part.trim().split(';');
      const qParam = params.map((p) => p.trim()).find((p) => p.startsWith('q='));
      const q = qParam ? Number(qParam.slice(2)) : 1;
      return { tag: tag.trim(), q: Number.isFinite(q) ? q : 0, index };
    })
    .filter((entry) => entry.tag && entry.tag !== '*' && entry.q > 0)
    .sort((a, b) => b.q - a.q || a.index - b.index);
  for (const { tag } of ranked) {
    const locale = normalizeLocale(tag);
    if (locale) {
      return locale;
    }
  }
  return fallback;
}

/* ------------------------------------------------------------------ server language */

/** Language of texts without a known receiver (see module comment). */
let serverLocale = SOURCE_LOCALE;

/** The current server language. */
export const getServerLocale = () => serverLocale;

/**
 * Resolves the server language from the app setting and the system language.
 *
 * Order: an explicit app language (`de` / `en`) -> the system language if supported -> English if a
 * system language is known but not supported (e.g. `fr`) -> the source language when nothing is known
 * (e.g. the development server, which has no ioBroker system language).
 *
 * @param {unknown} preference app setting `app.language` (`auto`, `de`, `en`)
 * @param {unknown} systemLanguage ioBroker system language (`system.config` -> `common.language`, see lib/web.js)
 * @returns {'de'|'en'}
 */
export function resolveServerLocale(preference, systemLanguage) {
  const explicit = normalizeLocale(preference);
  if (explicit) {
    return explicit;
  }
  if (typeof systemLanguage === 'string' && systemLanguage.trim()) {
    return normalizeLocale(systemLanguage) ?? FALLBACK_LOCALE;
  }
  return SOURCE_LOCALE;
}

/**
 * Sets the server language (called whenever the configuration is applied, see app/apply-config.js).
 *
 * @param {unknown} preference app setting `app.language`
 * @param {unknown} [systemLanguage] ioBroker system language
 * @returns {string} the resolved locale
 */
export function setServerLocale(preference, systemLanguage) {
  serverLocale = resolveServerLocale(preference, systemLanguage);
  return serverLocale;
}

/**
 * Cleans the app setting `app.language`; anything unknown becomes `auto`.
 *
 * @param {unknown} value stored setting
 * @returns {string} `auto` or a supported locale
 */
export const sanitizeLanguageSetting = (value) => (LANGUAGE_SETTINGS.includes(value) ? value : 'auto');

/* ------------------------------------------------------------------ translation */

/**
 * Language a text is rendered in while {@link stringifyLocalized} / {@link withLocale} run; null otherwise.
 * Serialization is synchronous, so a module-level variable is safe here.
 */
let activeLocale = null;
/** Number of localized texts rendered so far (lets {@link stringifyLocalized} detect localized content). */
let renderedTexts = 0;

/** Locale a text without an explicit locale is rendered in right now. */
const currentLocale = () => activeLocale ?? serverLocale;

/**
 * Renders any placeholder value: localized texts in `locale`, null/undefined as empty text, the rest as string.
 *
 * @param {unknown} value placeholder value
 * @param {string} [locale] target language (default: the current language)
 * @returns {string} the rendered value
 */
export function renderValue(value, locale = currentLocale()) {
  if (value instanceof I18nText) {
    return value.format(locale);
  }
  return value == null ? '' : String(value);
}

/**
 * The text of `key` in `locale` (lookup order: locale -> English -> German -> the key itself) with its
 * `{placeholders}` filled. Placeholders without a value are kept as they are (makes missing values visible).
 *
 * @param {string} locale target language
 * @param {string} key catalog key, e.g. `api.unknownDatapoint`
 * @param {Record<string, unknown>} [values] placeholder values; localized texts are rendered in `locale`
 */
export function translate(locale, key, values = {}) {
  const lang = normalizeLocale(locale) ?? SOURCE_LOCALE;
  const catalog = [lang, FALLBACK_LOCALE, SOURCE_LOCALE].map((code) => CATALOGS[code]).find((c) => Object.hasOwn(c, key));
  const template = catalog ? catalog[key] : key;
  return template.replace(/\{(\w+)\}/g, (match, name) => (values[name] === undefined ? match : renderValue(values[name], lang)));
}

/**
 * A text that is rendered in the language of whoever receives it.
 *
 * `toString()` (template literals, string concatenation) renders in the current language (the server
 * language outside of a localized serialization); `toJSON()` does the same and lets
 * {@link stringifyLocalized} detect that the serialized value contains localized texts.
 */
export class I18nText {
  /**
   * @param {string} key catalog key of a text with `{placeholders}`
   * @param {Record<string, unknown>} [values] placeholder values (may contain further I18nText objects)
   */
  constructor(key, values = {}) {
    this.key = key;
    this.values = values;
  }

  /**
   * The text in `locale`.
   *
   * @param {string} [locale] target language (default: the current language)
   * @returns {string} the rendered text
   */
  format(locale = currentLocale()) {
    return translate(locale, this.key, this.values);
  }

  /**
   * The text in the current language (template literals, string concatenation).
   *
   * @returns {string} the rendered text
   */
  toString() {
    return this.format();
  }

  /**
   * The text in the current language for `JSON.stringify` (counted, see {@link stringifyLocalized}).
   *
   * @returns {string} the rendered text
   */
  toJSON() {
    renderedTexts++;
    return this.format();
  }
}

/** A localized text whose rendering needs code (lists, dates, numbers); see {@link computedText}. */
class ComputedText extends I18nText {
  #render;

  /** @param {(locale: string) => string} render */
  constructor(render) {
    super('');
    this.#render = render;
  }

  format(locale = currentLocale()) {
    return this.#render(normalizeLocale(locale) ?? SOURCE_LOCALE);
  }
}

/**
 * A localized text: `tr('cameras.offline', { name })`.
 *
 * @param {string} key catalog key
 * @param {Record<string, unknown>} [values]
 */
export const tr = (key, values) => new I18nText(key, values);

/**
 * A localized text produced by a function of the locale, e.g. a time in the receiver's format:
 * `computedText((locale) => new Date(ts).toLocaleTimeString(intlTag(locale)))`.
 *
 * @param {(locale: string) => string} render
 */
export const computedText = (render) => new ComputedText(render);

/**
 * A localized enumeration ("Papier, Bio und Restmüll" / "Paper, Bio and Restmüll"); the items may be plain
 * strings or localized texts.
 *
 * @param {unknown[]} items
 */
export const listText = (items) =>
  computedText((locale) =>
    new Intl.ListFormat(intlTag(locale), { style: 'long', type: 'conjunction' }).format(items.map((item) => renderValue(item, locale))),
  );

/**
 * True for a value that is rendered per receiver.
 *
 * @param {unknown} value any value
 * @returns {boolean} true for an {@link I18nText}
 */
export const isLocalized = (value) => value instanceof I18nText;

/* ------------------------------------------------------------------ errors */

/**
 * An error whose text is shown to the user. `message` is the English rendering (for logs and tests),
 * `text` the localized text for HTTP answers and pushed states, `status` an optional HTTP status code.
 */
export class LocalizedError extends Error {
  /**
   * @param {string} key catalog key
   * @param {Record<string, unknown>} [values] placeholder values
   * @param {{cause?: unknown, status?: number}} [options]
   */
  constructor(key, values = {}, options = {}) {
    const text = tr(key, values);
    super(text.format('en'), options.cause === undefined ? undefined : { cause: options.cause });
    this.name = 'LocalizedError';
    this.text = text;
    if (options.status !== undefined) {
      this.status = options.status;
    }
  }
}

/**
 * The user-facing text of any thrown value: the localized text of a {@link LocalizedError}, otherwise its
 * message wrapped as a text (a message that is a catalog key is translated, anything else passes through).
 *
 * @param {unknown} err
 * @returns {I18nText}
 */
export function errorText(err) {
  if (err instanceof I18nText) {
    return err;
  }
  if (err?.text instanceof I18nText) {
    return err.text;
  }
  return tr(String(err?.message ?? err ?? ''));
}

/* ------------------------------------------------------------------ serialization */

/**
 * Runs `fn` with `locale` as the language of every text rendered inside (synchronously).
 *
 * @template T
 * @param {string} locale
 * @param {() => T} fn
 * @returns {T}
 */
export function withLocale(locale, fn) {
  const previous = activeLocale;
  activeLocale = normalizeLocale(locale) ?? serverLocale;
  try {
    return fn();
  } finally {
    activeLocale = previous;
  }
}

/**
 * JSON-serializes `value` with every localized text rendered in `locale`.
 *
 * @param {unknown} value value to serialize
 * @param {string} locale language of the localized texts
 * @returns {{json: string, localized: boolean}} `localized` tells whether the value contained localized texts
 *   (if not, the same JSON can be sent to receivers of any language)
 */
export function stringifyLocalized(value, locale) {
  const before = renderedTexts;
  const json = withLocale(locale, () => JSON.stringify(value));
  return { json, localized: renderedTexts !== before };
}

/**
 * Serializer for one message sent to many receivers: renders the message once per language, or exactly
 * once when it contains no localized texts at all (the common case of state updates).
 *
 * @param {unknown} value
 * @returns {(locale: string) => string}
 */
export function localizedSerializer(value) {
  let shared = null;
  const perLocale = new Map();
  return (locale) => {
    if (shared !== null) {
      return shared;
    }
    let json = perLocale.get(locale);
    if (json === undefined) {
      const result = stringifyLocalized(value, locale);
      if (!result.localized) {
        return (shared = result.json);
      }
      json = result.json;
      perLocale.set(locale, json);
    }
    return json;
  };
}

/**
 * Express middleware: determines the language of the request (`?lang=` -> `Accept-Language` -> server
 * language) as `req.locale` and renders the localized texts of every `res.json()` answer in it.
 * Idempotent, so it can sit on the public router and on the app without double work.
 */
export function localizeResponses() {
  return (req, res, next) => {
    if (!req.locale) {
      req.locale = normalizeLocale(req.query?.lang) ?? negotiate(req.headers['accept-language']);
      const json = res.json.bind(res);
      res.json = (body) => withLocale(req.locale, () => json(body));
    }
    next();
  };
}
