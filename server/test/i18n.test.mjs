import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  CATALOGS,
  LocalizedError,
  computedText,
  errorText,
  getServerLocale,
  listText,
  localizeResponses,
  localizedSerializer,
  negotiate,
  normalizeLocale,
  resolveServerLocale,
  sanitizeLanguageSetting,
  setServerLocale,
  stringifyLocalized,
  tr,
  translate,
} from '../src/i18n/index.js';
import { connectionLocale } from '../src/app/live.js';

/**
 * Runs `fn` with a temporary server language.
 *
 * @param {string} locale server language while `fn` runs
 * @param {() => unknown} fn the code to run
 * @returns {unknown} the result of `fn`
 */
function withServerLocale(locale, fn) {
  const before = getServerLocale();
  setServerLocale(locale);
  try {
    return fn();
  } finally {
    setServerLocale(before);
  }
}

test('translate looks up the key in the language, then English, then German, else returns the key', () => {
  assert.equal(translate('en', 'api.unknownDatapoint'), 'Unknown datapoint');
  assert.equal(translate('de', 'api.unknownDatapoint'), 'Unbekannter Datenpunkt');
  assert.equal(translate('en', 'api.moduleDisabled', { id: 'spotify' }), 'Module spotify is disabled');
  // missing values stay visible, unknown languages render German, unknown keys (e.g. third-party messages) pass through
  assert.equal(translate('en', 'api.moduleDisabled'), 'Module {id} is disabled');
  assert.equal(translate('xx', 'api.unknownDatapoint'), 'Unbekannter Datenpunkt');
  assert.equal(translate('en', 'ECONNREFUSED 10.0.0.1:443'), 'ECONNREFUSED 10.0.0.1:443');
});

test('localized texts render nested values in the language of the receiver', () => {
  const inner = computedText((locale) => (locale === 'en' ? 'kitchen' : 'Küche'));
  const text = tr('{room}: {count}', { room: inner, count: 2 });
  assert.equal(text.format('de'), 'Küche: 2');
  assert.equal(text.format('en'), 'kitchen: 2');
  assert.equal(listText(['A', 'B', inner]).format('de'), 'A, B und Küche');
  assert.equal(listText(['A', 'B', inner]).format('en'), 'A, B and kitchen');
});

test('toString and JSON follow the server language outside of a localized serialization', () => {
  const text = computedText((locale) => locale);
  withServerLocale('en', () => {
    assert.equal(`${text}`, 'en');
    assert.equal(JSON.stringify({ text }), '{"text":"en"}');
  });
  withServerLocale('de', () => assert.equal(String(text), 'de'));
});

test('normalizeLocale and negotiate pick supported languages by quality', () => {
  assert.equal(normalizeLocale('de-AT'), 'de');
  assert.equal(normalizeLocale('EN_us'), 'en');
  assert.equal(normalizeLocale('fr'), null);
  assert.equal(normalizeLocale(undefined), null);
  assert.equal(negotiate('fr-FR,fr;q=0.9,en;q=0.8,de;q=0.7', 'de'), 'en');
  assert.equal(negotiate('de;q=0.5,en;q=0.9', 'de'), 'en');
  assert.equal(negotiate('*, fr', 'de'), 'de');
  assert.equal(negotiate('en;q=0', 'de'), 'de');
  assert.equal(negotiate(undefined, 'en'), 'en');
});

test('the server language follows the app setting, then the system language', () => {
  assert.equal(resolveServerLocale('en', 'de'), 'en');
  assert.equal(resolveServerLocale('auto', 'de'), 'de');
  assert.equal(resolveServerLocale('auto', 'en'), 'en');
  // a known but unsupported system language falls back to English, no hint at all to the source language
  assert.equal(resolveServerLocale('auto', 'fr'), 'en');
  assert.equal(resolveServerLocale('auto', ''), 'de');
  assert.equal(resolveServerLocale(undefined, undefined), 'de');
  assert.equal(sanitizeLanguageSetting('en'), 'en');
  assert.equal(sanitizeLanguageSetting('fr'), 'auto');
});

test('LocalizedError logs in English and keeps the localized text for the receiver', () => {
  const err = new LocalizedError('api.sceneNotFound', {}, { status: 404 });
  assert.equal(err.message, 'Scene not found');
  assert.equal(err.status, 404);
  assert.equal(errorText(err), err.text);
  assert.equal(err.text.format('de'), 'Szene nicht gefunden');
  // plain errors pass their message through
  assert.equal(errorText(new Error('ECONNREFUSED')).format('en'), 'ECONNREFUSED');
  assert.equal(errorText('kaputt').format('de'), 'kaputt');
});

test('a broadcast is rendered once per language, or once in total without localized texts', () => {
  let renders = 0;
  const text = computedText((locale) => {
    renders++;
    return locale;
  });
  const localized = localizedSerializer({ t: 'alerts', text });
  assert.equal(localized('de'), '{"t":"alerts","text":"de"}');
  assert.equal(localized('en'), '{"t":"alerts","text":"en"}');
  assert.equal(localized('de'), '{"t":"alerts","text":"de"}');
  assert.equal(renders, 2);

  const plain = localizedSerializer({ t: 'states', states: { a: 1 } });
  assert.equal(plain('de'), plain('en'));
  assert.equal(stringifyLocalized({ a: 1 }, 'en').localized, false);
  assert.equal(stringifyLocalized({ text }, 'en').localized, true);
});

test('responses are rendered in the language of the request', () => {
  const middleware = localizeResponses();
  const run = (req) => {
    let sent = null;
    const res = { json: (body) => (sent = JSON.stringify(body)) };
    middleware(req, res, () => {});
    res.json({ text: computedText((locale) => locale) });
    return { locale: req.locale, sent };
  };
  assert.deepEqual(run({ headers: { 'accept-language': 'en-US,en;q=0.9' }, query: {} }), { locale: 'en', sent: '{"text":"en"}' });
  assert.deepEqual(run({ headers: { 'accept-language': 'en' }, query: { lang: 'de' } }), { locale: 'de', sent: '{"text":"de"}' });
  withServerLocale('en', () => assert.equal(run({ headers: {} }).locale, 'en'));
});

test('a WebSocket connection takes its language from the URL, then from its headers', () => {
  assert.equal(connectionLocale({ url: '/ws?token=x&lang=en', headers: { 'accept-language': 'de' } }), 'en');
  assert.equal(connectionLocale({ url: '/ws?token=x', headers: { 'accept-language': 'en-GB' } }), 'en');
  withServerLocale('de', () => assert.equal(connectionLocale({ url: '/ws', headers: {} }), 'de'));
});

test('every catalog file is sorted by key', () => {
  const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..', 'i18n');
  for (const code of Object.keys(CATALOGS)) {
    for (const name of fs.readdirSync(path.join(root, code)).filter((n) => /^server(\.[\w-]+)?\.json$/.test(n))) {
      const keys = Object.keys(JSON.parse(fs.readFileSync(path.join(root, code, name), 'utf8')));
      assert.deepEqual(
        keys,
        [...keys].sort((a, b) => a.localeCompare(b)),
        `order of i18n/${code}/${name}`,
      );
    }
  }
});

test('every catalog has the same keys, non-empty texts and the same placeholders', () => {
  const placeholders = (text) => [...text.matchAll(/\{(\w+)\}/g)].map((m) => m[1]).sort();
  const reference = Object.keys(CATALOGS.de).sort();
  for (const [code, catalog] of Object.entries(CATALOGS)) {
    assert.deepEqual(Object.keys(catalog).sort(), reference, `keys of ${code}`);
    for (const [key, text] of Object.entries(catalog)) {
      assert.ok(typeof text === 'string' && text.trim(), `${code}: empty text for ${key}`);
      assert.deepEqual(placeholders(text), placeholders(CATALOGS.de[key]), `${code}: placeholders of ${key}`);
    }
  }
});

/**
 * Every JavaScript file and integration profile (JSON) below server/src.
 *
 * @param {string} dir folder to search recursively
 * @returns {string[]} paths of the files
 */
function sourceFiles(dir) {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const file = path.join(dir, entry.name);
    return entry.isDirectory() ? sourceFiles(file) : /\.(js|json)$/.test(file) ? [file] : [];
  });
}

/** Literals of the code that look like keys but are none. */
const NOT_KEYS = /\.(json|js|mjs|html|ics|png|svg)$|^iobroker\.mode$/;

test('every key the server code names exists in the catalogs, and every catalog key is used', () => {
  const src = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'src');
  const namespaces = new Set(Object.keys(CATALOGS.de).map((key) => key.split('.')[0]));
  const used = new Set();
  const missing = [];
  for (const file of sourceFiles(src)) {
    const code = fs.readFileSync(file, 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
    // keys are quoted with ' in the code and with " in the profiles
    for (const [, text] of code.matchAll(/['"]([a-z][A-Za-z0-9]*(?:\.[A-Za-z0-9]+)+)['"]/g)) {
      // file names and configuration paths look like keys, too
      if (!namespaces.has(text.split('.')[0]) || NOT_KEYS.test(text)) {
        continue;
      }
      used.add(text);
      if (!Object.hasOwn(CATALOGS.de, text)) {
        missing.push(`${path.relative(src, file)}: ${text}`);
      }
    }
  }
  assert.deepEqual(missing, []);
  assert.deepEqual(
    Object.keys(CATALOGS.de).filter((key) => !used.has(key)),
    [],
  );
});
