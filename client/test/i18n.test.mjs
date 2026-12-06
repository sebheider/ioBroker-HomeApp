import { test } from 'node:test';
import assert from 'node:assert/strict';
import { getLocale, setLocale, t } from '../src/lib/i18n.ts';

test('translations switch with locale, interpolate values and fall back to source text', () => {
  const originalLocale = getLocale();
  try {
    setLocale('en');
    assert.equal(t('Übersicht'), 'Overview');
    assert.equal(t('Stufe {level} von 5', { level: 3 }), 'Level 3 of 5');
    assert.equal(t('A newly added label'), 'A newly added label');
    setLocale('de');
    assert.equal(t('Übersicht'), 'Übersicht');
  } finally {
    setLocale(originalLocale);
  }
});

test('locale selection persists for this browser', (tst) => {
  const originalLocale = getLocale();
  const originalStorage = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
  const values = new Map();
  Object.defineProperty(globalThis, 'localStorage', {
    configurable: true,
    value: {
      getItem: (key) => values.get(key) ?? null,
      setItem: (key, value) => values.set(key, value),
    },
  });
  tst.after(() => {
    setLocale(originalLocale);
    if (originalStorage) Object.defineProperty(globalThis, 'localStorage', originalStorage);
    else delete globalThis.localStorage;
  });

  const firstLocale = originalLocale === 'en' ? 'de' : 'en';
  const secondLocale = firstLocale === 'en' ? 'de' : 'en';
  setLocale(firstLocale);
  assert.equal(values.get('homeapp.locale'), firstLocale);
  setLocale(secondLocale);
  assert.equal(values.get('homeapp.locale'), secondLocale);
});
