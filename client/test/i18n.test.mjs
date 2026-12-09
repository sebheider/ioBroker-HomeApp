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
import en from '../src/lib/locales/en.ts';

const SRC = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'src');

/** Restores the language state of the module after a test. */
function restoreLocale(tst) {
  const device = getLocalePreference();
  const app = getAppLocale();
  tst.after(() => {
    setAppLocale(app);
    setLocalePreference(device);
  });
}

test('translations switch with locale, interpolate values and fall back to source text', (tst) => {
  restoreLocale(tst);
  setLocale('en');
  assert.equal(t('Übersicht'), 'Overview');
  assert.equal(t('Stufe {level} von 5', { level: 3 }), 'Level 3 of 5');
  assert.equal(t('A newly added label'), 'A newly added label');
  assert.equal(t('Fehler {status}'), 'Error {status}');
  setLocale('de');
  assert.equal(t('Übersicht'), 'Übersicht');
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

/** Every `.ts` / `.tsx` file below src/, except the catalogs themselves. */
function sourceFiles(dir = SRC) {
  const out = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const file = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      if (entry.name !== 'locales') out.push(...sourceFiles(file));
    } else if (/\.tsx?$/.test(entry.name)) out.push(file);
  }
  return out;
}

/** German source texts the code passes to t() literally, or as text props of the self-translating settings blocks. */
function sourceTexts() {
  const texts = new Map();
  const literal = /\b(?:t|translate)\(\s*(['"])((?:(?!\1)[^\\]|\\.)*)\1/g;
  const props = /<(?:Field|Card|Switch)\b(?:[^>]|=>)*?\b(?:label|hint|title)="([^"]+)"/g;
  for (const file of sourceFiles()) {
    if (file.endsWith(`${path.sep}i18n.ts`)) continue;
    const source = fs.readFileSync(file, 'utf8');
    for (const m of source.matchAll(literal)) texts.set(m[2].replace(/\\(['"\\])/g, '$1'), file);
    for (const m of source.matchAll(props)) texts.set(m[1], file);
  }
  return texts;
}

test('every German source text of the code has an English translation', () => {
  const missing = [...sourceTexts()].filter(([text]) => /\p{L}/u.test(text) && !(text in en)).map(([text, file]) => `${path.relative(SRC, file)}: ${text}`);
  assert.deepEqual(missing, []);
});

test('English translations keep every placeholder of their source text', () => {
  const placeholders = (s) => [...s.matchAll(/\{(\w+)\}/g)].map((m) => m[1]).sort();
  for (const [key, value] of Object.entries(en)) {
    assert.ok(value.trim(), `empty translation for ${key}`);
    assert.deepEqual(placeholders(value), placeholders(key), `placeholders of ${key}`);
  }
});
