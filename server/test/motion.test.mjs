// Motion hub: cooldown per camera and kind, pop-up decision, rising edges of ioBroker datapoints;
// Surveillance Station: event classification, login and camera list against a fake DSM.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import http from 'node:http';
import { MotionHub, normalizeKind } from '../src/motion.js';
import { kindPopupAllowed } from '../src/popup-rules.js';
import { SurveillanceClient } from '../src/synology.js';
import { MotionEventTracker } from '../src/synology/motion-events.js';

const config = (app = {}, cameras = []) => ({
  app: { motionPopup: true, peoplePopup: true, popupRules: [], ...app },
  surveillance: { motionCooldownSeconds: 60 },
  cameras,
});

const hub = (cfg) => {
  const h = new MotionHub(
    () => cfg,
    (id) => (String(id) === '1' ? 'Eingang' : undefined),
  );
  const events = [];
  h.on('motion', (e) => events.push(e));
  return { h, events };
};

test('normalizeKind maps free text to motion / people', () => {
  assert.equal(normalizeKind('Person'), 'people');
  assert.equal(normalizeKind('erweitert'), 'people');
  assert.equal(normalizeKind(undefined), 'motion');
  assert.equal(normalizeKind('bewegung'), 'motion');
});

test('cooldown is kept per camera and kind', () => {
  const { h, events } = hub(config());
  assert.equal(h.trigger({ cameraId: 1, source: 'Test' }), true);
  assert.equal(h.trigger({ cameraId: 1, source: 'Test' }), false, 'same camera and kind within cooldown');
  assert.equal(h.trigger({ cameraId: 1, source: 'Test', kind: 'people' }), true, 'people is not blocked by motion');
  assert.equal(h.trigger({ cameraId: 2, source: 'Test' }), true);
  assert.equal(events.length, 3);
  assert.equal(events[0].name, 'Eingang');
  assert.equal(events[2].name, 'Kamera 2');
  assert.deepEqual(
    h.recent.map((e) => e.cameraId),
    ['2', '1', '1'],
    'newest first',
  );
});

test('recent motion history covers the six-hour activity timeline', () => {
  const originalNow = Date.now;
  let now = 1_700_000_000_000;
  Date.now = () => now;
  try {
    const { h } = hub(config());
    for (let i = 0; i < 31; i++) {
      h.trigger({ cameraId: String(i), source: 'Test' });
    }
    assert.equal(h.recent.length, 31, 'keep more than the previous 30-event limit');

    now += 6 * 60 * 60 * 1000 + 1;
    h.trigger({ cameraId: 'new', source: 'Test' });
    assert.deepEqual(
      h.recent.map((e) => e.cameraId),
      ['new'],
      'discard events outside the timeline',
    );
  } finally {
    Date.now = originalNow;
  }
});

test('pop-up flag combines global, schedule and per-camera switches; hidden cameras are ignored', () => {
  const { h, events } = hub(
    config({ peoplePopup: false }, [
      { id: '1', popupMotion: false },
      { id: '2', hidden: true },
      { id: '3', popup: false },
    ]),
  );
  h.trigger({ cameraId: '1', source: 'T', kind: 'motion' });
  h.trigger({ cameraId: '4', source: 'T', kind: 'people' });
  h.trigger({ cameraId: '4', source: 'T', kind: 'motion' });
  h.trigger({ cameraId: '3', source: 'T', kind: 'motion' });
  assert.equal(h.trigger({ cameraId: '2', source: 'T' }), false);
  assert.deepEqual(
    events.map((e) => [e.cameraId, e.kind, e.popup]),
    [
      ['1', 'motion', false],
      ['4', 'people', false],
      ['4', 'motion', true],
      ['3', 'motion', false],
    ],
  );
});

test('kindPopupAllowed respects the global switch of the kind', () => {
  assert.equal(kindPopupAllowed({ motionPopup: false }, 'motion', '1'), false);
  assert.equal(kindPopupAllowed({ motionPopup: false }, 'people', '1'), true);
  assert.equal(kindPopupAllowed(undefined, 'people', '1'), true);
});

test('ioBroker datapoints fire only on a rising edge', () => {
  const { h, events } = hub(config({}, [{ id: '5', motionState: 'm.5', peopleState: 'p.5' }]));
  h.onState('m.5', { val: true }); // first value after connecting: no event
  h.onState('m.5', { val: false });
  h.onState('m.5', { val: 1 });
  h.onState('m.5', { val: true }); // still on: no new event
  h.onState('p.5', { val: 'false' });
  h.onState('p.5', { val: 'true' });
  assert.deepEqual(
    events.map((e) => [e.cameraId, e.kind, e.source]),
    [
      ['5', 'motion', 'ioBroker'],
      ['5', 'people', 'ioBroker'],
    ],
  );
});

test('Surveillance Station events: the first poll only records, new ones are classified by reason', () => {
  const tracker = new MotionEventTracker();
  const cfg = { eventReasons: '2, 3', peopleReasons: '7' };
  assert.deepEqual(tracker.update([{ id: 1, reason: 2, cameraId: 5 }], cfg), []);
  const list = [
    { id: 1, reason: 2, cameraId: 5 }, // already known
    { id: 2, reason: 7, camera_id: 6 },
    { id: 3, reason: 0, cameraId: 5 }, // continuous recording
    { id: 4, reason: 3, camId: 7 },
  ];
  assert.deepEqual(tracker.update(list, cfg, 1000), [
    { cameraId: '6', kind: 'people', reason: '7' },
    { cameraId: '7', kind: 'motion', reason: '3' },
  ]);
  assert.deepEqual(tracker.reasonStats, { 0: { count: 1, last: 1000 }, 3: { count: 1, last: 1000 }, 7: { count: 1, last: 1000 } });
  assert.deepEqual(tracker.update(list, cfg), [], 'nothing new');
});

/**
 * Fake DSM: API discovery, login (answered by `login`) and the camera list.
 *
 * @param {import('node:test').TestContext} t the test (closes the server when it ends)
 * @param {(params: Record<string, string>) => object} login answers a login request (its parameters)
 * @returns {Promise<{logins: Array<Record<string, string>>, cfg: object}>} the received logins and the
 *   Surveillance Station settings for the fake
 */
async function fakeDsm(t, login) {
  const logins = [];
  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url, 'http://dsm');
    let body = '';
    for await (const chunk of req) {
      body += chunk;
    }
    const params = Object.fromEntries(new URLSearchParams(body || url.search));
    const api = (path, maxVersion) => ({ path, maxVersion, minVersion: 1 });
    let answer = { success: false, error: { code: 103 } };
    if (url.pathname === '/webapi/query.cgi') {
      answer = { success: true, data: { 'SYNO.API.Auth': api('auth.cgi', 7), 'SYNO.SurveillanceStation.Camera': api('entry.cgi', 9) } };
    } else if (url.pathname === '/webapi/auth.cgi') {
      logins.push(params);
      answer = login(params);
    } else if (params.method === 'List' && params._sid === 'S1') {
      answer = { success: true, data: { cameras: [{ id: 3, newName: 'Hof' }, { id: 4 }] } };
    }
    res.setHeader('Content-Type', 'application/json');
    res.end(JSON.stringify(answer));
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => {
    server.closeAllConnections();
    server.close();
  });
  return { logins, cfg: { enabled: true, host: '127.0.0.1', port: server.address().port, account: 'cam', password: 'pw' } };
}

test('SurveillanceClient: a rejected login is a localized status error and stops the retries', async (t) => {
  const dsm = await fakeDsm(t, () => ({ success: false, error: { code: 400 } }));
  const client = new SurveillanceClient();
  t.after(() => client.stop());
  client.configure(dsm.cfg);
  await once(client, 'status');
  const { connected, error } = client.status();
  assert.equal(connected, false);
  assert.equal(error.format('en'), 'Wrong user name or password');
  assert.equal(error.format('de'), 'Benutzername oder Passwort falsch');
  await client.refreshCameras();
  assert.equal(dsm.logins.length, 1, 'credential problems are not retried');
  await assert.rejects(new SurveillanceClient().snapshot('1'), { message: 'The Surveillance Station is not set up' });
});

test('SurveillanceClient: camera list and a 2-factor code that is used only once', async (t) => {
  const dsm = await fakeDsm(t, () => ({ success: true, data: { sid: 'S1', did: 'D1' } }));
  const client = new SurveillanceClient();
  t.after(() => client.stop());
  const deviceIds = [];
  client.on('deviceId', (id) => deviceIds.push(id));
  client.configure({ ...dsm.cfg }, '123 456');
  await once(client, 'status');
  assert.deepEqual(client.status().error, null);
  assert.deepEqual(client.cameras, [
    { id: '3', name: 'Hof', enabled: true },
    { id: '4', name: 'Kamera 4', enabled: true },
  ]);
  assert.deepEqual(deviceIds, ['D1']);
  client.session.dropLogin();
  await client.refreshCameras();
  assert.deepEqual(
    dsm.logins.map((p) => [p.otp_code, p.device_id]),
    [
      ['123456', undefined],
      [undefined, 'D1'],
    ],
    'the renewal sends the device token instead of the code',
  );
});
