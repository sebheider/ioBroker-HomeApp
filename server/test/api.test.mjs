import { test } from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import { localizeResponses } from '../src/i18n/index.js';
import { registerApiRoutes } from '../src/routes/index.js';
import { checkedByIoBroker, onlySimulated, requireAdmin, requireOperateRight } from '../src/app/access.js';
import { IoBrokerSource } from '../src/iobroker.js';

test('disabled modules reject direct API requests', async (t) => {
  const app = express();
  registerApiRoutes(app, {
    store: { effective: { modules: { weather: false, printer: false, spotify: false } } },
    getSource: () => ({ states: new Map() }),
    motion: { recent: [] },
    alerts: { list: () => [] },
    printer: { data: null },
    spotify: { current: () => null },
    statusPayload: () => ({}),
    cameraList: () => [],
  });
  const server = app.listen(0);
  t.after(() => new Promise((resolve) => server.close(resolve)));
  await new Promise((resolve) => server.once('listening', resolve));
  for (const id of ['weather', 'printer', 'spotify']) {
    const response = await fetch(`http://127.0.0.1:${server.address().port}/api/${id}`);
    assert.equal(response.status, 404);
    assert.match((await response.json()).error, /deaktiviert/);
  }
});

test('API routes use the active source and only accept configured state ids', async (t) => {
  const writes = [];
  const source = {
    states: new Map([['light.living', { val: true, ts: 1, ack: true }]]),
    set: async (...args) => writes.push(args),
  };
  const app = express();
  app.use(express.json());
  app.use(localizeResponses());
  registerApiRoutes(app, {
    store: {
      publicConfig: () => ({ appName: 'Test' }),
      stateIds: () => new Set(['light.living']),
    },
    getSource: () => source,
    userOf: () => 'system.user.anna',
    motion: { recent: [] },
    alerts: { list: () => [] },
    printer: { data: null },
    spotify: { current: () => null },
    statusPayload: () => ({ connected: true }),
    cameraList: () => [],
  });
  const server = app.listen(0);
  t.after(
    () =>
      new Promise((resolve, reject) => {
        server.close((err) => (err ? reject(err) : resolve()));
      }),
  );
  await new Promise((resolve) => server.once('listening', resolve));
  const base = `http://127.0.0.1:${server.address().port}`;

  const bootstrap = await fetch(`${base}/api/bootstrap`);
  assert.equal(bootstrap.status, 200);
  assert.deepEqual((await bootstrap.json()).states, { 'light.living': { val: true, ts: 1, ack: true } });

  const invalid = await fetch(`${base}/api/state`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'accept-language': 'en-GB,en;q=0.9' },
    body: JSON.stringify({ id: 'system.unknown', value: true }),
  });
  assert.equal(invalid.status, 400);
  // the error is worded in the language of the request
  assert.deepEqual(await invalid.json(), { error: 'Unknown datapoint' });
  const german = await fetch(`${base}/api/state?lang=de`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ id: 'system.unknown', value: true }),
  });
  assert.deepEqual([german.status, await german.json()], [400, { error: 'Unbekannter Datenpunkt' }]);
  assert.deepEqual(writes, []);

  const valid = await fetch(`${base}/api/state`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ id: 'light.living', value: false }),
  });
  assert.equal(valid.status, 200);
  // written with the rights of the user of the request
  assert.deepEqual(writes, [['light.living', false, { user: 'system.user.anna' }]]);
});

test('without a user resolver writes and scenes run without a user (the rights of web apply)', async (t) => {
  const writes = [];
  const app = express();
  app.use(express.json());
  registerApiRoutes(app, {
    store: {
      stateIds: () => new Set(['light.living']),
      effective: { scenes: [{ id: 'off', actions: [{ state: 'light.living', value: false }] }] },
    },
    getSource: () => ({ states: new Map(), set: async (...args) => writes.push(args) }),
    // what createApp passes when it got no `userOf` (e.g. the dev server)
    userOf: undefined,
    motion: { recent: [] },
    alerts: { list: () => [] },
    printer: { data: null },
    spotify: { current: () => null },
    statusPayload: () => ({}),
    cameraList: () => [],
  });
  const server = app.listen(0);
  t.after(() => new Promise((resolve) => server.close(resolve)));
  await new Promise((resolve) => server.once('listening', resolve));
  const base = `http://127.0.0.1:${server.address().port}`;
  const post = (url, body) =>
    fetch(`${base}${url}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  assert.equal((await post('/api/state', { id: 'light.living', value: true })).status, 200);
  assert.deepEqual(await (await post('/api/scenes/off/run', {})).json(), { ok: true, failed: 0 });
  assert.deepEqual(writes, [
    ['light.living', true, { user: undefined }],
    ['light.living', false, { user: undefined }],
  ]);
});

test('Pushover test message uses the stored keys when the settings page sends none', async (t) => {
  const sent = [];
  const pushover = { send: async (msg, cfg) => sent.push([msg.title, cfg.user, cfg.token, cfg.device]), status: () => ({ active: true }) };
  const app = express();
  app.use(express.json());
  registerApiRoutes(app, {
    store: { raw: { pushover: { user: 'STORED_USER', token: 'STORED_TOKEN' } }, stateIds: () => new Set() },
    getSource: () => ({ states: new Map() }),
    motion: { recent: [] },
    alerts: { list: () => [] },
    printer: { data: null },
    spotify: { current: () => null },
    statusPayload: () => ({}),
    cameraList: () => [],
    pushover,
  });
  const server = app.listen(0);
  t.after(() => new Promise((resolve) => server.close(resolve)));
  await new Promise((resolve) => server.once('listening', resolve));
  const post = (body) =>
    fetch(`http://127.0.0.1:${server.address().port}/api/pushover/test`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    });

  assert.equal((await post({ user: '', token: '', device: 'phone' })).status, 200);
  assert.equal((await post({ user: 'NEW', token: '' })).status, 200);
  assert.deepEqual(sent, [
    ['HomeApp', 'STORED_USER', 'STORED_TOKEN', 'phone'],
    ['HomeApp', 'NEW', 'STORED_TOKEN', ''],
  ]);
});

test('changing the app needs an administrator, operating it does not; non-administrators get no tokens', async (t) => {
  const writes = [];
  const app = express();
  app.use(express.json());
  app.use(localizeResponses());
  // the user comes from a header here, the way web's login provides req.user
  const userOf = (req) => `system.user.${req.get('x-user')}`;
  const isAdmin = async (req) => req.get('x-user') === 'admin';
  app.use(requireAdmin(isAdmin));
  registerApiRoutes(app, {
    store: {
      publicConfig: () => ({}),
      editableConfig: () => ({ appName: 'Test' }),
      raw: { webhookToken: 'w', kioskToken: 'k' },
      update: () => {},
      stateIds: () => new Set(['light.living']),
    },
    getSource: () => ({ states: new Map(), set: async (...args) => writes.push(args), search: () => [] }),
    userOf,
    isAdmin,
    motion: { recent: [] },
    alerts: { list: () => [] },
    printer: { data: null },
    spotify: { current: () => null },
    statusPayload: () => ({}),
    cameraList: () => [],
  });
  const server = app.listen(0);
  t.after(() => new Promise((resolve) => server.close(resolve)));
  await new Promise((resolve) => server.once('listening', resolve));
  const base = `http://127.0.0.1:${server.address().port}`;
  const call = (user, method, url, body) =>
    fetch(`${base}${url}`, {
      method,
      headers: { 'content-type': 'application/json', 'x-user': user, 'accept-language': 'en' },
      body: body && JSON.stringify(body),
    });

  const refused = await call('anna', 'PUT', '/api/config', { appName: 'x' });
  assert.deepEqual(
    [refused.status, await refused.json()],
    [403, { error: 'Only ioBroker administrators may change the settings of HomeApp.' }],
  );
  assert.equal((await call('anna', 'GET', '/api/iobroker/search?q=x')).status, 403);
  // the router of the app ignores case and a trailing slash and answers HEAD with the GET handler: none of these
  // spellings may slip past the check
  for (const [method, url] of [
    ['PUT', '/api/config/'],
    ['PUT', '/API/config'],
    ['PUT', '/Api/Config//'],
    ['GET', '/API/iobroker/search?q=x'],
    ['HEAD', '/api/iobroker/search?q=x'],
  ]) {
    assert.equal((await call('anna', method, url, method === 'PUT' ? { appName: 'x' } : undefined)).status, 403, `${method} ${url}`);
  }
  assert.equal((await call('admin', 'PUT', '/api/config', { appName: 'x' })).status, 200);
  assert.equal((await call('admin', 'GET', '/api/iobroker/search?q=x')).status, 200);

  // operating stays open; the user's own rights apply to the write
  assert.equal((await call('anna', 'POST', '/api/state', { id: 'light.living', value: true })).status, 200);
  assert.deepEqual(writes, [['light.living', true, { user: 'system.user.anna' }]]);

  assert.deepEqual(await (await call('anna', 'GET', '/api/config')).json(), { config: { appName: 'Test' } });
  assert.deepEqual(await (await call('admin', 'GET', '/api/config')).json(), {
    config: { appName: 'Test' },
    webhookToken: 'w',
    kioskToken: 'k',
  });
  assert.deepEqual((await (await call('anna', 'GET', '/api/bootstrap')).json()).access, { user: 'anna', admin: false });
});

test('administrators are the user admin and the members of the group administrator', async () => {
  let reads = 0;
  const adapter = {
    getForeignObjectsAsync: async () => {
      reads++;
      return {
        'system.group.administrator': { _id: 'system.group.administrator', common: { members: ['system.user.admin', 'system.user.bob'] } },
        'system.group.user': { _id: 'system.group.user', common: { members: ['system.user.anna'] } },
      };
    },
  };
  const source = new IoBrokerSource(adapter);
  assert.equal(await source.isAdministrator('system.user.bob'), true);
  assert.equal(await source.isAdministrator('system.user.anna'), false);
  assert.equal(await source.isAdministrator('system.user.admin'), true);
  assert.equal(reads, 1, 'the groups are read once and reused for a while');
  assert.equal(await new IoBrokerSource(null).isAdministrator('system.user.anna'), true, 'without ioBroker everybody is');
});

test('operating needs the right to write states; a user without it may only look', async (t) => {
  const writes = [];
  const app = express();
  app.use(express.json());
  app.use(localizeResponses());
  const userOf = (req) => `system.user.${req.get('x-user')}`;
  const isAdmin = async (req) => req.get('x-user') === 'admin';
  app.use(requireAdmin(isAdmin));
  let simulated = {};
  app.use(
    requireOperateRight(
      async (req) => req.get('x-user') !== 'viewer',
      () => simulated,
    ),
  );
  registerApiRoutes(app, {
    store: {
      publicConfig: () => ({}),
      editableConfig: () => ({}),
      raw: {},
      update: () => {},
      stateIds: () => new Set(['light.living']),
      effective: { scenes: [{ id: 'evening', actions: [{ state: 'light.living', value: false }] }] },
    },
    getSource: () => ({ states: new Map(), set: async (...args) => writes.push(args), search: () => [] }),
    userOf,
    isAdmin,
    motion: { recent: [] },
    alerts: { list: () => [], ackAll: () => 0 },
    printer: { data: null },
    spotify: { current: () => null },
    statusPayload: () => ({}),
    cameraList: () => [],
    allAlerts: () => [],
  });
  const server = app.listen(0);
  t.after(() => new Promise((resolve) => server.close(resolve)));
  await new Promise((resolve) => server.once('listening', resolve));
  const base = `http://127.0.0.1:${server.address().port}`;
  const call = (user, method, url, body) =>
    fetch(`${base}${url}`, {
      method,
      headers: { 'content-type': 'application/json', 'x-user': user, 'accept-language': 'en' },
      body: body && JSON.stringify(body),
    });

  const refused = await call('viewer', 'POST', '/api/state', { id: 'light.living', value: true });
  assert.deepEqual(
    [refused.status, await refused.json()],
    [403, { error: 'This user may only look: in ioBroker it has no right to write states.' }],
  );
  assert.equal((await call('viewer', 'POST', '/api/scenes/evening/run')).status, 403);
  assert.equal((await call('viewer', 'POST', '/api/alerts/ack')).status, 403);
  assert.deepEqual(writes, [], 'nothing was written for the viewer');
  // looking stays possible
  assert.equal((await call('viewer', 'GET', '/api/config')).status, 200);
  assert.equal((await call('viewer', 'GET', '/api/alerts')).status, 200);

  assert.equal((await call('anna', 'POST', '/api/state', { id: 'light.living', value: true })).status, 200);
  assert.deepEqual(writes, [['light.living', true, { user: 'system.user.anna' }]]);

  // in demo mode the viewer may play with the simulated installation, but nothing else
  simulated = { demo: true };
  writes.length = 0;
  assert.equal((await call('viewer', 'POST', '/api/state', { id: 'light.living', value: false })).status, 200);
  assert.equal((await call('viewer', 'POST', '/API/Scenes/evening/run/')).status, 200);
  assert.equal((await call('viewer', 'POST', '/api/alerts/ack')).status, 200);
  assert.deepEqual(writes, [
    ['light.living', false, { user: 'system.user.viewer' }],
    ['light.living', false, { user: 'system.user.viewer' }],
  ]);
  assert.equal((await call('viewer', 'POST', '/api/printer/command', { action: 'pause' })).status, 403, 'a real printer');
  assert.equal((await call('viewer', 'POST', '/api/waste/refresh')).status, 403);
});

test('only requests to something simulated pass for a user who may only look', () => {
  const req = (method, path) => ({ method, path });
  assert.equal(onlySimulated(req('POST', '/api/state'), {}), false);
  assert.equal(onlySimulated(req('POST', '/api/state'), { demo: true }), true);
  assert.equal(onlySimulated(req('POST', '/api/scenes/evening/run'), { demo: true }), true);
  assert.equal(onlySimulated(req('POST', '/api/alerts/door/ack'), { demo: true }), true);
  assert.equal(onlySimulated(req('PUT', '/api/state'), { demo: true }), false, 'only the method of the route');
  assert.equal(onlySimulated(req('POST', '/api/state/x'), { demo: true }), false);
  // printer and Spotify count by themselves: in demo mode a configured printer or linked account is real
  assert.equal(onlySimulated(req('POST', '/api/printer/command'), { demo: true }), false);
  assert.equal(onlySimulated(req('POST', '/api/printer/command'), { printer: true }), true);
  assert.equal(onlySimulated(req('POST', '/api/spotify/command'), { demo: true, printer: true }), false);
  assert.equal(onlySimulated(req('POST', '/api/spotify/command'), { spotify: true }), true);
  assert.equal(onlySimulated(req('POST', '/api/spotify/logout'), { demo: true, spotify: true }), false);
  assert.equal(onlySimulated(req('POST', '/api/waste/refresh'), { demo: true, printer: true, spotify: true }), false);
});

test('requireOperateRight refuses when the check fails', async () => {
  const middleware = requireOperateRight(async () => {
    throw new Error('ioBroker does not answer');
  });
  let status = 0;
  let passed = false;
  const res = { status: (code) => ((status = code), res), json: () => res };
  await middleware({ method: 'POST' }, res, () => (passed = true));
  assert.equal(status, 403);
  assert.equal(passed, false);
  await middleware({ method: 'GET' }, res, () => (passed = true));
  assert.equal(passed, true, 'reading needs no check');
});

test('the web components keep the rights ioBroker gives the user', async () => {
  assert.equal(checkedByIoBroker({ method: 'POST', path: '/api/wc/sendto' }), true);
  assert.equal(checkedByIoBroker({ method: 'POST', path: '/API/WC/State/' }), true);
  assert.equal(checkedByIoBroker({ method: 'POST', path: '/api/state' }), false);
  assert.equal(checkedByIoBroker({ method: 'POST', path: '/api/wcx/state' }), false);
  // the bridge checks state rights and "sendto" itself: a viewer whose group may send messages keeps that
  const middleware = requireOperateRight(async () => false);
  let passed = false;
  await middleware({ method: 'POST', path: '/api/wc/sendto' }, {}, () => (passed = true));
  assert.equal(passed, true);
});

test('mayOperate: administrators and members of a group that may write states', async () => {
  const adapter = {
    getForeignObjectsAsync: async () => ({
      'system.group.administrator': {
        _id: 'system.group.administrator',
        common: { members: ['system.user.bob'], acl: { state: { write: false } } },
      },
      'system.group.user': {
        _id: 'system.group.user',
        common: { members: ['system.user.anna'], acl: { state: { read: true, write: true } } },
      },
      'system.group.viewer': {
        _id: 'system.group.viewer',
        common: { members: ['system.user.viewer'], acl: { state: { read: true, write: false } } },
      },
      'system.group.legacy': { _id: 'system.group.legacy', common: { members: ['system.user.old'] } },
    }),
  };
  const source = new IoBrokerSource(adapter);
  assert.equal(await source.mayOperate('system.user.admin'), true);
  assert.equal(await source.mayOperate('system.user.bob'), true, 'administrators always may');
  assert.equal(await source.mayOperate('system.user.anna'), true);
  assert.equal(await source.mayOperate('system.user.viewer'), false);
  assert.equal(await source.mayOperate('system.user.old'), false, 'a group without permissions grants nothing');
  assert.equal(await source.mayOperate('system.user.nobody'), false);
  assert.equal(await new IoBrokerSource(null).mayOperate('system.user.viewer'), true, 'without ioBroker everybody may');

  // the same check for any operation, as web's socket does it before a call
  assert.equal(await source.mayAccess('system.user.viewer', 'state', 'read'), true);
  assert.equal(await source.mayAccess('system.user.viewer', 'state', 'write'), false);
  assert.equal(await source.mayAccess('system.user.viewer', 'object', 'read'), false, 'not granted by its group');
  assert.equal(await source.mayAccess('system.user.bob', 'object', 'write'), true, 'administrators always may');
  assert.equal(await source.mayAccess('system.user.old', 'state', 'read'), false);
});

test('the discovery can be limited by a scope and lists what it can be limited to', async (t) => {
  const objects = new Map([
    ['hue.0.Lamp.on', { type: 'state', common: { name: 'Lamp', role: 'switch.light' } }],
    ['zigbee.0.Plug.state', { type: 'state', common: { name: 'Plug', role: 'switch' } }],
    ['enum.rooms.kitchen', { type: 'enum', common: { name: 'Küche', members: ['zigbee.0.Plug'] } }],
  ]);
  const app = express();
  app.use(express.json());
  app.use(localizeResponses());
  registerApiRoutes(app, {
    store: { isDemo: false },
    getSource: () => ({ connected: true, discoveryObjects: objects, read: async () => undefined }),
    discover: async () => ({
      rooms: [{ id: 'r1' }, { id: 'r2' }],
      devices: [
        { id: 'lamp', room: 'r1', states: { power: 'hue.0.Lamp.on' } },
        { id: 'plug', room: 'r2', states: { power: 'zigbee.0.Plug.state' } },
      ],
      energy: null,
      scenes: [],
      weather: null,
      integrations: [],
    }),
  });
  const server = app.listen(0);
  t.after(() => new Promise((resolve) => server.close(resolve)));
  await new Promise((resolve) => server.once('listening', resolve));
  const base = `http://127.0.0.1:${server.address().port}`;
  const run = async (scope) =>
    (
      await (
        await fetch(`${base}/api/discovery`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ scope }),
        })
      ).json()
    ).devices.map((d) => d.id);

  assert.deepEqual(await run(undefined), ['lamp', 'plug']);
  assert.deepEqual(await run({ folders: ['hue.0'] }), ['lamp']);
  assert.deepEqual(await run({ rooms: ['enum.rooms.kitchen'] }), ['plug']);
  const scopes = await (await fetch(`${base}/api/discovery/scopes`)).json();
  assert.deepEqual(
    scopes.folders.map((f) => f.id),
    ['hue.0', 'hue.0.Lamp', 'zigbee.0', 'zigbee.0.Plug'],
  );
  assert.deepEqual(scopes.rooms, [{ id: 'enum.rooms.kitchen', name: 'Küche', count: 1 }]);
});
