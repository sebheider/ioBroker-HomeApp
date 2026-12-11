// Frigate NVR: configuration, camera list, snapshots, live streams and login against a fake Frigate;
// the merge of its cameras into the app's camera list and the person counts of ioBroker.frigate as
// detections of the motion hub.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import http from 'node:http';
import { buildCameraList } from '../src/cameras.js';
import { FrigateClient, frigateCameraId, frigateCameraName, sanitizeFrigate } from '../src/frigate.js';
import { parseFrigateCameras } from '../src/frigate/client.js';
import { MotionHub } from '../src/motion.js';

// camera section of `/api/config` of a real Frigate 0.18 (shortened)
const CONFIG = {
  cameras: {
    inner: { enabled: true, detect: { enabled: true, width: 640, height: 368 }, ui: { order: 0, dashboard: true } },
    cockpit: { enabled: true, detect: { enabled: true, width: 1536, height: 432 }, ui: { order: 0, dashboard: true } },
    Mast: { enabled: true, detect: { enabled: true, width: 2560, height: 1440 }, ui: { order: 0, dashboard: true } },
    BigMast: { enabled: false, detect: { enabled: false }, ui: { order: -1 }, friendly_name: 'Big mast' },
    'bad/name': { enabled: true },
  },
};

const JPEG = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0xff, 0xd9]);

/**
 * Starts a fake Frigate.
 *
 * @param {{auth?: {user: string, password: string}}} [options] with `auth` every API call except the
 *   login needs the token the login issues
 * @returns {Promise<{base: object, requests: string[], close: () => Promise<void>, logins: () => number}>}
 */
async function fakeFrigate({ auth } = {}) {
  const requests = [];
  let logins = 0;
  const token = 'tok-123';
  const server = http.createServer((req, res) => {
    requests.push(`${req.method} ${req.url}`);
    if (req.method === 'POST' && req.url === '/api/login') {
      let body = '';
      req.on('data', (chunk) => (body += chunk));
      req.on('end', () => {
        logins++;
        const { user, password } = JSON.parse(body);
        if (!auth || user !== auth.user || password !== auth.password) {
          res.writeHead(401).end();
          return;
        }
        res.writeHead(200, { 'Set-Cookie': `frigate_token=${token}; Path=/; HttpOnly` }).end('{}');
      });
      return;
    }
    if (auth && req.headers.authorization !== `Bearer ${token}`) {
      res.writeHead(401).end();
      return;
    }
    const url = new URL(req.url, 'http://frigate');
    if (url.pathname === '/api/config') {
      res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify(CONFIG));
    } else if (/^\/api\/\w+\/latest\.jpg$/.test(url.pathname)) {
      res.writeHead(200, { 'Content-Type': 'image/jpeg' }).end(JPEG);
    } else if (/^\/api\/\w+$/.test(url.pathname)) {
      res.writeHead(200, { 'Content-Type': 'multipart/x-mixed-replace;boundary=frame' });
      res.end(Buffer.concat([Buffer.from('--frame\r\nContent-Type: image/jpeg\r\n\r\n'), JPEG, Buffer.from('\r\n')]));
    } else {
      res.writeHead(404).end();
    }
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  return {
    base: { enabled: true, host: '127.0.0.1', port: server.address().port, https: false, instance: '', streamFps: 5 },
    requests,
    logins: () => logins,
    close: () => new Promise((resolve) => server.close(resolve)),
  };
}

/**
 * Configures a client and waits for its first camera refresh.
 *
 * @param {object} cfg `frigate` section
 * @returns {Promise<FrigateClient>}
 */
async function connected(cfg) {
  const client = new FrigateClient();
  const status = once(client, 'status');
  client.configure(cfg);
  await status;
  return client;
}

test('sanitizeFrigate: defaults, pasted addresses and the ioBroker instance', () => {
  assert.deepEqual(sanitizeFrigate(), {
    enabled: false,
    host: '',
    port: 5000,
    https: false,
    verifySsl: false,
    username: '',
    password: '',
    instance: '',
    streamFps: 5,
  });
  const pasted = sanitizeFrigate({ host: 'https://frigate.local:8971/review', enabled: true });
  assert.deepEqual([pasted.host, pasted.port, pasted.https, pasted.enabled], ['frigate.local', 8971, true, true]);
  assert.deepEqual(
    [sanitizeFrigate({ host: '192.0.2.10:5000' }).host, sanitizeFrigate({ host: '192.0.2.10:5000' }).port],
    ['192.0.2.10', 5000],
  );
  assert.equal(sanitizeFrigate({ https: true }).port, 8971, 'the authenticated port is the HTTPS default');
  assert.equal(sanitizeFrigate({ instance: 'frigate.0' }).instance, 'frigate.0');
  assert.equal(sanitizeFrigate({ instance: 'frigate.0.inner' }).instance, '', 'only an adapter instance');
  assert.equal(sanitizeFrigate({ streamFps: 99 }).streamFps, 15);
  assert.equal(sanitizeFrigate({ password: ' pass word ' }).password, ' pass word ', 'the password is kept as typed');
});

test('camera ids: the frigate- prefix and only valid Frigate names', () => {
  assert.equal(frigateCameraId('Mast'), 'frigate-Mast');
  assert.equal(frigateCameraName('frigate-Mast'), 'Mast');
  assert.equal(frigateCameraName('frigate-front_door-2'), 'front_door-2');
  assert.equal(frigateCameraName('21'), null, 'Surveillance Station ids are no Frigate cameras');
  assert.equal(frigateCameraName('frigate-../api/config'), null, 'a crafted name never reaches a URL');
  assert.equal(frigateCameraName('frigate-'), null);
});

test('parseFrigateCameras: order of the Frigate dashboard, friendly names, detectors and stream heights', () => {
  const cameras = parseFrigateCameras(CONFIG, 'frigate.0');
  assert.deepEqual(
    cameras.map((c) => [c.id, c.name, c.enabled, c.streamHeight]),
    [
      ['frigate-BigMast', 'Big mast', false, 720],
      ['frigate-cockpit', 'cockpit', true, 432],
      ['frigate-inner', 'inner', true, 368],
      ['frigate-Mast', 'Mast', true, 1080],
    ],
  );
  assert.equal(cameras[0].motionState, 'frigate.0.BigMast.motion');
  assert.equal(cameras[0].peopleState, 'frigate.0.BigMast.person');
  assert.equal(parseFrigateCameras(CONFIG)[0].motionState, null, 'no detectors without an instance');
  assert.deepEqual(parseFrigateCameras(null), []);
  assert.deepEqual(parseFrigateCameras({ cameras: 'x' }), []);
});

test('FrigateClient reads the cameras, serves snapshots and opens MJPEG streams', async () => {
  const frigate = await fakeFrigate();
  const client = await connected({ ...frigate.base, instance: 'frigate.0' });
  try {
    assert.deepEqual(client.status(), { enabled: true, connected: true, error: null, cameras: 4 });
    assert.deepEqual(client.detectorStateIds().slice(0, 2), ['frigate.0.BigMast.motion', 'frigate.0.BigMast.person']);
    assert.equal(client.owns('frigate-inner'), true);
    assert.equal(client.owns('7'), false);

    const low = await client.snapshot('frigate-inner', 'low');
    assert.equal(low.type, 'image/jpeg');
    assert.deepEqual(low.body, JPEG);
    await client.snapshot('frigate-inner', 'low');
    assert.equal(frigate.requests.filter((r) => r.includes('latest.jpg')).length, 1, 'snapshots are shared for a moment');
    await client.snapshot('frigate-inner', 'high');
    assert.ok(frigate.requests.includes('GET /api/inner/latest.jpg?height=360&quality=70'));
    assert.ok(frigate.requests.includes('GET /api/inner/latest.jpg?quality=95'));
    await client.snapshot('frigate-inner', 'x1');
    await client.snapshot('frigate-inner', 'x2');
    assert.equal(
      frigate.requests.filter((r) => r === 'GET /api/inner/latest.jpg?quality=80').length,
      1,
      'unknown qualities are "balanced" and share its picture',
    );
    assert.equal(client.snapshots.size, 3, 'at most one cache entry per camera and quality');
    await assert.rejects(client.snapshot('frigate-../api/config'), (err) => err.status === 404);

    const stream = await client.openStream('frigate-cockpit');
    assert.match(stream.headers['content-type'], /multipart/);
    assert.equal(client.activeStreams, 1);
    stream.resume();
    await once(stream, 'close');
    assert.equal(client.activeStreams, 0, 'the slot is released when the stream ends');
    assert.ok(frigate.requests.includes('GET /api/cockpit?fps=5&height=432'), 'stream in the detect height of the camera');
  } finally {
    client.stop();
    await frigate.close();
  }
});

test('FrigateClient logs in on 401 and sends the token; wrong or missing logins stop the retries', async () => {
  const frigate = await fakeFrigate({ auth: { user: 'viewer', password: 'secret' } });
  try {
    const client = await connected({ ...frigate.base, username: 'viewer', password: 'secret' });
    assert.equal(client.connected, true);
    assert.equal(client.cameras.length, 4);
    assert.equal((await client.snapshot('frigate-Mast')).type, 'image/jpeg');
    assert.equal(frigate.logins(), 1, 'one login serves the following requests');
    client.stop();

    const wrong = await connected({ ...frigate.base, username: 'viewer', password: 'wrong' });
    assert.equal(wrong.connected, false);
    assert.equal(wrong.authFailed, true);
    assert.equal(wrong.error.key, 'frigate.wrongCredentials');
    wrong.stop();

    const none = await connected(frigate.base);
    assert.equal(none.error.key, 'frigate.loginRequired');
    assert.equal(none.authFailed, true);
    none.stop();
  } finally {
    await frigate.close();
  }
});

test('FrigateClient: disabled or without host it stays idle; an unreachable Frigate shows up in the status', async () => {
  const idle = new FrigateClient();
  idle.configure({ enabled: true, host: '' });
  assert.deepEqual(idle.status(), { enabled: false, connected: false, error: null, cameras: 0 });
  await assert.rejects(idle.snapshot('frigate-inner'), (err) => err.text?.key === 'frigate.notConfigured');

  const frigate = await fakeFrigate();
  const port = frigate.base.port;
  await frigate.close();
  const client = await connected({ ...frigate.base, port });
  assert.equal(client.connected, false);
  assert.equal(client.error.key, 'frigate.unreachable');
  assert.equal(client.authFailed, false, 'a network error is retried');
  client.stop();
});

test('buildCameraList: Frigate cameras bring their detectors, the overrides of the user win', () => {
  const reported = [{ id: '3', name: 'Garage' }, ...parseFrigateCameras({ cameras: { inner: {}, cockpit: {} } }, 'frigate.0')];
  const configured = [{ id: 'frigate-inner', name: 'Salon', motionState: 'alias.0.salon.motion' }];
  const list = buildCameraList({ configured, isDemo: false, reported, recentMotion: [] });
  assert.deepEqual(
    list.map((c) => [c.id, c.name, c.motionState, c.peopleState]),
    [
      ['3', 'Garage', null, null],
      ['frigate-cockpit', 'cockpit', 'frigate.0.cockpit.motion', 'frigate.0.cockpit.person'],
      ['frigate-inner', 'Salon', 'alias.0.salon.motion', 'frigate.0.inner.person'],
    ],
  );
});

test('MotionHub: detectors of the camera list, and a person count above zero counts as a detection', () => {
  const cfg = { app: { motionPopup: true, peoplePopup: true, popupRules: [] }, surveillance: { motionCooldownSeconds: 0 }, cameras: [] };
  const detectors = [{ id: 'frigate-inner', motionState: 'frigate.0.inner.motion', peopleState: 'frigate.0.inner.person' }];
  const hub = new MotionHub(
    () => cfg,
    () => 'inner',
    () => detectors,
  );
  const events = [];
  hub.on('motion', (e) => events.push([e.cameraId, e.kind]));
  hub.onState('frigate.0.inner.person', { val: 0 }); // first value after connecting: no event
  hub.onState('frigate.0.inner.person', { val: 2 }); // two people walk in
  hub.onState('frigate.0.inner.person', { val: 3 }); // still people: no new edge
  hub.onState('frigate.0.inner.person', { val: 0 });
  hub.onState('frigate.0.inner.motion', { val: false });
  hub.onState('frigate.0.inner.motion', { val: true });
  assert.deepEqual(events, [
    ['frigate-inner', 'people'],
    ['frigate-inner', 'motion'],
  ]);
});
