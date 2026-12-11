// Token comparison, camera list, the push and wake-up texts of the event wiring and the small shared helpers.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { stopIntegrations } from '../src/app/context.js';
import { wireEvents } from '../src/app/events.js';
import { createAlertFanout } from '../src/app/notifications.js';
import { safeEqual } from '../src/auth.js';
import { buildCameraList } from '../src/cameras.js';
import { getServerLocale, setServerLocale } from '../src/i18n/index.js';
import { AlertTracker } from '../src/pushover.js';
import { writeFileAtomic } from '../src/util/fs.js';
import { clamp, clampNumber, finiteOrNull, round, round1 } from '../src/util/number.js';
import { isOn, searchObjects } from '../src/util/states.js';
import { escapeRegExp } from '../src/util/text.js';
import { nextDelay } from '../src/util/timers.js';

/**
 * `texts` rendered as they reach a phone or a wall display, once with each server language.
 *
 * @param {Array<string|import('../src/i18n/index.js').I18nText>} texts plain or localized texts
 * @returns {Record<string, string[]>} the rendered texts by server language (`de`, `en`)
 */
function inServerLanguages(texts) {
  const before = getServerLocale();
  const rendered = {};
  for (const locale of ['de', 'en']) {
    setServerLocale(locale);
    rendered[locale] = texts.map(String);
  }
  setServerLocale(before);
  return rendered;
}

test('push notifications and wake-ups of camera and printer events are worded in the server language', () => {
  const pushed = [];
  const wakes = [];
  const emitter = (extra = {}) => Object.assign(new EventEmitter(), extra);
  const ctx = {
    store: {},
    iobroker: emitter(),
    demo: emitter(),
    kiosk: emitter({ wake: (wake) => wakes.push(wake) }),
    surveillance: emitter({ snapshot: async () => null }),
    frigate: emitter({ snapshot: async () => null }),
    motion: emitter(),
    alerts: emitter(),
    waste: emitter(),
    ventilation: emitter(),
    printer: emitter({ data: {} }),
    spotify: emitter(),
    pushover: { cfg: { cameraFollowPopup: true }, notify: (event, n) => pushed.push([event, n]), wants: () => false },
    statusPayload: () => ({}),
  };
  const live = { broadcast: () => {}, queueState: () => {}, sendRadar: () => {} };
  wireEvents(ctx, { live, alertFanout: { broadcastAlerts: () => {} }, demoKiosk: { syncRadar: () => {} } });

  ctx.motion.emit('motion', { cameraId: '21', name: 'Terrasse', kind: 'people', popup: true });
  // with `cameraFollowPopup` a detection without pop-up is not pushed
  ctx.motion.emit('motion', { cameraId: '22', name: 'Garage', kind: 'motion', popup: false });
  ctx.pushover.cfg.cameraFollowPopup = false;
  ctx.motion.emit('motion', { cameraId: '22', name: 'Garage', kind: 'motion', popup: false });
  ctx.printer.emit('popup', { reason: 'done' });

  assert.deepEqual(
    pushed.map(([event, n]) => [event, n.title, n.view]),
    [
      ['people', 'Terrasse', 'cameras'],
      ['motion', 'Garage', 'cameras'],
    ],
  );
  assert.deepEqual(inServerLanguages(pushed.map(([, n]) => n.message)), {
    de: ['Person erkannt (Terrasse)', 'Bewegung erkannt (Garage)'],
    en: ['Person detected (Terrasse)', 'Motion detected (Garage)'],
  });
  assert.deepEqual(
    wakes.map((w) => [w.reason, w.severity]),
    [
      ['camera', 'alarm'],
      ['printer', 'info'],
    ],
  );
  assert.deepEqual(inServerLanguages([wakes[1].title]), { de: ['3D-Druck'], en: ['3D print'] });
});

test('an own notification that is over is pushed as an all-clear in the server language', () => {
  const pushed = [];
  let list = [{ id: 'frost', name: 'Frost', message: 'Garten bei -2 °C', severity: 'warning', since: 1 }];
  const ctx = {
    kiosk: { wake: () => {} },
    pushover: { notify: (event, n) => pushed.push([event, n]), wants: () => true },
    pushTracker: new AlertTracker(),
    alertRules: [{ id: 'frost' }],
    allAlerts: () => list,
  };
  const { broadcastAlerts } = createAlertFanout(ctx, () => {});
  broadcastAlerts();
  list = [];
  broadcastAlerts();
  assert.deepEqual(
    pushed.map(([event]) => event),
    ['warning', 'cleared'],
  );
  const [, cleared] = pushed[1];
  assert.deepEqual(inServerLanguages([cleared.title, cleared.message]), {
    de: ['Entwarnung: Frost', 'Vorbei: Garten bei -2 °C'],
    en: ['All clear: Frost', 'Over: Garten bei -2 °C'],
  });
});

test('stopIntegrations also stops the Surveillance Station client (its polling must not survive an unload)', () => {
  const stopped = [];
  const ctx = new Proxy({}, { get: (_target, name) => ({ stop: () => stopped.push(name) }) });
  stopIntegrations(ctx);
  assert.ok(stopped.includes('surveillance'), stopped.join(', '));
  assert.ok(stopped.includes('history'), 'the history is persisted');
});

test('safeEqual: only identical tokens match', () => {
  assert.equal(safeEqual('token', 'token'), true);
  assert.equal(safeEqual('token', 'tokenx'), false);
});

test('buildCameraList: overrides, configured-only cameras, motion fallback, hidden cameras', () => {
  const list = buildCameraList({
    isDemo: false,
    reported: [
      { id: '1', name: 'Cam1', enabled: true },
      { id: '2', name: 'Cam2', enabled: false },
      { id: '3', name: 'Cam3' },
    ],
    configured: [
      { id: 1, name: 'Eingang', room: 'aussen', popupPeople: false, motionState: 'x.motion' },
      { id: '3', hidden: true },
      { id: '9' },
    ],
    recentMotion: [
      { cameraId: '21', name: 'Terrasse' },
      { cameraId: '1', name: 'ignored' },
    ],
  });
  assert.deepEqual(
    list.map((c) => c.id),
    ['1', '2', '9', '21'],
  );
  assert.deepEqual(list[0], {
    id: '1',
    name: 'Eingang',
    room: 'aussen',
    enabled: true,
    hidden: false,
    popup: true,
    popupMotion: true,
    popupPeople: false,
    motionState: 'x.motion',
    peopleState: null,
  });
  assert.equal(list[1].enabled, false);
  assert.equal(list[2].name, 'Kamera 9');
  assert.equal(list[3].name, 'Terrasse');
});

test('buildCameraList: in demo mode only the configured cameras count', () => {
  const list = buildCameraList({
    isDemo: true,
    reported: [{ id: '7', name: 'x' }],
    configured: [{ id: '1', name: 'Eingang' }],
    recentMotion: [{ cameraId: '5', name: 'y' }],
  });
  assert.deepEqual(
    list.map((c) => [c.id, c.name]),
    [['1', 'Eingang']],
  );
});

test('util helpers', () => {
  const objects = [
    { id: 'hm.0.a.STATE', name: 'Küche Licht' },
    { id: 'hm.0.b.STATE', name: 'Bad Licht' },
    { id: 'hm.0.c.LEVEL', name: 'Küche Rollladen' },
  ];
  assert.deepEqual(
    searchObjects(objects, 'küche state').map((o) => o.id),
    ['hm.0.a.STATE'],
  );
  assert.equal(searchObjects(objects, '', 2).length, 2, 'stops at the limit');
  assert.equal(round(1.23456, 2), 1.23);
  assert.equal(round(2.25), 2.3);
  assert.equal(clamp(12, 0, 10), 10);
  assert.equal(clamp(-1, 0, 10), 0);
  assert.deepEqual([true, 1, 'true', false, 0, 'false', null].map(isOn), [true, true, true, false, false, false, false]);
  assert.equal(new RegExp(`^${escapeRegExp('a.b (c)')}$`).test('a.b (c)'), true);
});

test('number helpers: clampNumber, finiteOrNull, round1, nextDelay', () => {
  assert.deepEqual(
    [null, undefined, '', 'x', NaN].map((v) => clampNumber(v, 1, 10, 5)),
    [5, 5, 5, 5, 5],
  );
  assert.deepEqual(
    ['3', 0, 12, -4.5].map((v) => clampNumber(v, 1, 10, 5)),
    [3, 1, 10, 1],
  );
  assert.deepEqual([1.5, '2', NaN, Infinity, null].map(finiteOrNull), [1.5, null, null, null, null]);
  assert.equal(round1(21.26), 21.3);
  assert.equal(round1(null), null);
  assert.deepEqual(
    [0, 1000, 8000, 16000].map((d) => nextDelay(d, 1000, 15000)),
    [1000, 2000, 15000, 15000],
  );
});

test('writeFileAtomic replaces the file and retries a busy rename', (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'homeapp-atomic-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, 'data.json');
  writeFileAtomic(file, '{"a":1}');
  assert.equal(fs.readFileSync(file, 'utf8'), '{"a":1}');
  assert.equal(fs.existsSync(`${file}.tmp`), false);

  const rename = fs.renameSync;
  let calls = 0;
  const busy = (code, times) => (from, to) => {
    calls++;
    if (calls <= times) {
      throw Object.assign(new Error(`${code}: rename failed`), { code });
    }
    return rename(from, to);
  };
  let mocked = t.mock.method(fs, 'renameSync', busy('EPERM', 2));
  writeFileAtomic(file, '{"a":2}', { retries: 3 });
  assert.equal(calls, 3, 'two busy attempts, then success');
  assert.equal(fs.readFileSync(file, 'utf8'), '{"a":2}');
  mocked.mock.restore();

  calls = 0;
  mocked = t.mock.method(fs, 'renameSync', busy('EBUSY', 5));
  assert.throws(() => writeFileAtomic(file, '{"a":3}', { retries: 2 }), { code: 'EBUSY' });
  assert.equal(calls, 3, 'gives up after the retries');
  mocked.mock.restore();

  calls = 0;
  mocked = t.mock.method(fs, 'renameSync', busy('ENOSPC', 1));
  assert.throws(() => writeFileAtomic(file, '{"a":4}', { retries: 5 }), { code: 'ENOSPC' });
  assert.equal(calls, 1, 'other errors are not retried');
  mocked.mock.restore();

  calls = 0;
  t.mock.method(fs, 'renameSync', busy('EPERM', 1));
  assert.throws(() => writeFileAtomic(file, '{"a":5}'), { code: 'EPERM' });
  assert.equal(calls, 1, 'no retries by default');
  assert.equal(fs.existsSync(`${file}.tmp`), false, 'the temp file of a failed write is removed');
  assert.equal(fs.readFileSync(file, 'utf8'), '{"a":2}', 'the old content survives');
});
