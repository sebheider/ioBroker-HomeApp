import { test } from 'node:test';
import assert from 'node:assert/strict';
import { setLocale } from '../src/lib/i18n.ts';
import { num, positionScale, timeAgo, toNum } from '../src/lib/format.ts';

setLocale('de');

test('timeAgo never shows negative durations for timestamps slightly in the future', () => {
  const relative = new Intl.RelativeTimeFormat('de', { numeric: 'always', style: 'short' });
  assert.match(timeAgo(Date.now() + 5000), /^vor 0 /);
  assert.equal(timeAgo(Date.now() - 30_000), relative.format(-30, 'second'));
  assert.equal(timeAgo(Date.now() - 5 * 60_000), relative.format(-5, 'minute'));
  assert.equal(timeAgo(Date.now() - 2 * 3_600_000), relative.format(-2, 'hour'));
});

test('cached number formatters keep the requested digits apart', () => {
  assert.equal(num(1234.5, 0), '1.235');
  assert.equal(num(2.345, 2), '2,35');
  assert.equal(num(2.345, 1), '2,3');
  assert.equal(num(2, 2), '2');
});

test('toNum accepts numeric strings as delivered by some adapters', () => {
  assert.equal(toNum('42'), 42);
  assert.equal(toNum('abc', 7), 7);
});

test('blind positions round-trip between hardware ranges and percent, including inversion', () => {
  for (const [min, max] of [
    [0, 100],
    [0, 1],
    [10, 90],
  ]) {
    for (const invert of [false, true]) {
      const scale = positionScale(min, max, invert);
      assert.equal(scale.value(0), invert ? max : min);
      assert.equal(scale.value(100), invert ? min : max);
      assert.equal(scale.percent(String((min + max) / 2)), 50);
      for (const percent of [0, 25, 50, 75, 100]) assert.equal(scale.percent(scale.value(percent)), percent);
      assert.equal(scale.percent(min - 1), invert ? 100 : 0);
      assert.equal(scale.percent(max + 1), invert ? 0 : 100);
    }
  }
  assert.throws(() => positionScale(0, 0), /Positionsbereich/);
});
