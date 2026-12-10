import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  LOCALES,
  getAppLocale,
  getLocale,
  getLocalePreference,
  intlLocale,
  resolveLocale,
  setAppLocale,
  setLocale,
  setLocalePreference,
  t,
} from '../src/lib/i18n.ts';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const SRC = path.join(HERE, '..', 'src');
const CATALOG_DIR = path.join(HERE, '..', '..', 'i18n');
const catalogs = Object.fromEntries(
  Object.keys(LOCALES).map((code) => [code, JSON.parse(fs.readFileSync(path.join(CATALOG_DIR, code, 'frontend.json'), 'utf8'))]),
);
const de = catalogs.de;

/** Restores the language state of the module after a test. */
function restoreLocale(tst) {
  const device = getLocalePreference();
  const app = getAppLocale();
  tst.after(() => {
    setAppLocale(app);
    setLocalePreference(device);
  });
}

/** A key of the catalog with the given German text (keys are generated, texts are stable). */
const keyOf = (text) => Object.keys(de).find((key) => de[key] === text);

test('texts follow the language, fill placeholders and fall back to the key', (tst) => {
  restoreLocale(tst);
  const overview = keyOf('Übersicht');
  const level = keyOf('Stufe {level} von 5');
  setLocale('en');
  assert.equal(t(overview), 'Overview');
  assert.equal(t(level, { level: 3 }), 'Level 3 of 5');
  assert.equal(t(level), 'Level {level} of 5');
  assert.equal(t('no.such.key'), 'no.such.key');
  setLocale('de');
  assert.equal(t(overview), 'Übersicht');
});

test('German texts of older versions (stored defaults, older servers) are still translated', (tst) => {
  restoreLocale(tst);
  setLocale('en');
  assert.equal(t('Übersicht'), 'Overview');
  assert.equal(t('Ein freier Text des Benutzers'), 'Ein freier Text des Benutzers');
});

test('locale selection persists for this browser, automatic forgets it', (tst) => {
  restoreLocale(tst);
  const originalStorage = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
  const values = new Map();
  Object.defineProperty(globalThis, 'localStorage', {
    configurable: true,
    value: {
      getItem: (key) => values.get(key) ?? null,
      setItem: (key, value) => values.set(key, value),
      removeItem: (key) => values.delete(key),
    },
  });
  tst.after(() => {
    if (originalStorage) Object.defineProperty(globalThis, 'localStorage', originalStorage);
    else delete globalThis.localStorage;
  });

  setLocale('en');
  assert.equal(values.get('homeapp.locale'), 'en');
  setLocale('de');
  assert.equal(values.get('homeapp.locale'), 'de');
  setLocalePreference('auto');
  assert.equal(values.has('homeapp.locale'), false);
  setAppLocale('en');
  assert.equal(values.get('homeapp.appLocale'), 'en');
  setAppLocale('nonsense');
  assert.equal(getAppLocale(), 'auto');
  assert.equal(values.has('homeapp.appLocale'), false);
});

test('the device choice beats the app default, which beats the browser', (tst) => {
  restoreLocale(tst);
  assert.equal(resolveLocale('de', 'en', 'en'), 'de');
  assert.equal(resolveLocale('auto', 'en', 'de'), 'en');
  assert.equal(resolveLocale('auto', 'auto', 'de'), 'de');

  setLocalePreference('auto');
  setAppLocale('en');
  assert.equal(getLocale(), 'en');
  setAppLocale('de');
  assert.equal(getLocale(), 'de');
  setLocalePreference('en');
  assert.equal(getLocale(), 'en');
});

test('Intl formatting prefers the regional variant of the browser, else the language default', () => {
  const browser = typeof navigator === 'undefined' ? [] : [...(navigator.languages ?? [navigator.language])];
  for (const locale of Object.keys(LOCALES)) {
    const regional = browser.find((tag) => tag.includes('-') && tag.toLowerCase().startsWith(`${locale}-`));
    assert.equal(intlLocale(locale), regional ?? LOCALES[locale].intl);
  }
});

test('every catalog has the same keys, non-empty texts and the same placeholders', () => {
  const placeholders = (s) => [...s.matchAll(/\{(\w+)\}/g)].map((m) => m[1]).sort();
  const reference = Object.keys(de).sort();
  for (const [code, catalog] of Object.entries(catalogs)) {
    assert.deepEqual(Object.keys(catalog).sort(), reference, `keys of ${code}`);
    for (const [key, text] of Object.entries(catalog)) {
      assert.equal(typeof text, 'string', `${code}: ${key}`);
      assert.ok(text.trim(), `${code}: empty text for ${key}`);
      assert.deepEqual(placeholders(text), placeholders(de[key]), `${code}: placeholders of ${key}`);
    }
  }
  // the catalogs are kept sorted, so diffs stay small and entries easy to find
  for (const [code, catalog] of Object.entries(catalogs))
    assert.deepEqual(
      Object.keys(catalog),
      [...Object.keys(catalog)].sort((a, b) => a.localeCompare(b)),
      `order of ${code}`,
    );
});

/** Every `.ts` / `.tsx` file below src/. */
function sourceFiles(dir = SRC) {
  const out = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const file = path.join(dir, entry.name);
    if (entry.isDirectory()) out.push(...sourceFiles(file));
    else if (/\.tsx?$/.test(entry.name)) out.push(file);
  }
  return out;
}

/** String literals of the code (comments removed first; good enough for the checks below). */
function literals() {
  const out = [];
  const literal = /(['"`])((?:(?!\1)[^\\\n]|\\.)*)\1/g;
  for (const file of sourceFiles()) {
    const code = fs
      .readFileSync(file, 'utf8')
      .replace(/\/\*[\s\S]*?\*\//g, '')
      .replace(/(^|[^:'"`\\])\/\/.*$/gm, '$1');
    for (const m of code.matchAll(literal)) out.push({ file: path.relative(SRC, file), text: m[2].replace(/\\(['"`\\])/g, '$1') });
  }
  return out;
}

const NAMESPACES = new Set(Object.keys(de).map((key) => key.split('.')[0]));
const looksLikeKey = (text) => /^[a-z][A-Za-z0-9]*(\.[A-Za-z0-9]+)+$/.test(text) && NAMESPACES.has(text.split('.')[0]);

test('every key the code names exists in the catalogs, and every catalog key is used', () => {
  const used = new Set();
  const missing = [];
  for (const { file, text } of literals()) {
    if (!looksLikeKey(text)) continue;
    used.add(text);
    if (!(text in de)) missing.push(`${file}: ${text}`);
  }
  assert.deepEqual(missing, []);
  assert.deepEqual(
    Object.keys(de).filter((key) => !used.has(key)),
    [],
  );
});

test('the code contains no texts of the catalogs (they belong into i18n/)', () => {
  // texts that read the same in every language (brand names, units) may appear in the code
  const languageSpecific = new Set(
    Object.keys(de)
      .filter((key) => Object.values(catalogs).some((catalog) => catalog[key] !== de[key]))
      .map((key) => de[key]),
  );
  const found = literals()
    .filter(({ text }) => languageSpecific.has(text))
    .map(({ file, text }) => `${file}: ${text}`);
  assert.deepEqual(found, []);
});
