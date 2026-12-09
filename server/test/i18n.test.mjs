import { test } from 'node:test';
import assert from 'node:assert/strict';
import en, { AREAS, conflicts } from '../src/i18n/en/index.js';
import {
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

/** Runs `fn` with a temporary server language. */
function withServerLocale(locale, fn) {
  const before = getServerLocale();
  setServerLocale(locale);
  try {
    return fn();
  } finally {
    setServerLocale(before);
  }
}

test('translate looks up the catalog, fills placeholders and falls back to the source text', () => {
  const [key, value] = Object.entries(en).find(([k]) => !k.includes('{')) ?? ['Unbekannter Datenpunkt', 'Unknown datapoint'];
  assert.equal(translate('en', key), value);
  assert.equal(translate('de', key), key);
  assert.equal(translate('en', 'Ein Text ohne Übersetzung {n}', { n: 3 }), 'Ein Text ohne Übersetzung 3');
  // missing values stay visible, unknown locales render the source language
  assert.equal(translate('xx', 'Hallo {name}'), 'Hallo {name}');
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
  const key = Object.keys(en).find((k) => !k.includes('{'));
  const err = new LocalizedError(key ?? 'Unbekannter Datenpunkt', {}, { status: 404 });
  assert.equal(err.message, translate('en', key ?? 'Unbekannter Datenpunkt'));
  assert.equal(err.status, 404);
  assert.equal(errorText(err), err.text);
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

test('catalogs: no conflicting duplicates and every placeholder survives the translation', () => {
  assert.deepEqual(conflicts(), []);
  const placeholders = (s) => [...s.matchAll(/\{(\w+)\}/g)].map((m) => m[1]).sort();
  for (const [area, catalog] of Object.entries(AREAS)) {
    for (const [key, value] of Object.entries(catalog)) {
      assert.equal(typeof value, 'string', `${area}: ${key}`);
      assert.ok(value.trim(), `${area}: empty translation for ${key}`);
      assert.deepEqual(placeholders(value), placeholders(key), `${area}: placeholders of ${key}`);
    }
  }
});
