import test from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import { WebComponentBridge, patternTest, sanitizeObject } from '../src/webcomponents/bridge.js';
import { registerWebComponentRoutes } from '../src/routes/webcomponents.js';
import { SubscriptionCounter } from '../src/util/subscriptions.js';
import { localizeResponses } from '../src/i18n/index.js';

/**
 * A fake adapter object of web: `anna` may read everything but `secret.*`, write only `light.*`; the admin
 * may do everything. Records subscriptions and sendTo calls.
 */
function fakeAdapter() {
  const states = {
    'light.living': { val: false, ack: true, ts: 1 },
    'secret.code': { val: '1234', ack: true, ts: 1 },
    'ping.0.host.alive': { val: true, ack: true, ts: 1 },
  };
  const objects = {
    'light.living': { _id: 'light.living', type: 'state', common: { name: 'Light', type: 'boolean' }, native: {} },
    'secret.code': { _id: 'secret.code', type: 'state', common: { name: 'Code' }, native: {} },
    'system.config': { _id: 'system.config', type: 'config', common: { language: 'de' }, native: { secret: 'abc', other: 1 } },
    'system.user.anna': {
      _id: 'system.user.anna',
      type: 'user',
      common: { name: 'anna', password: 'pbkdf2$hash', externalAuthentication: { totp: 'x' }, enabled: true },
      native: {},
    },
    'system.adapter.ping.0': {
      _id: 'system.adapter.ping.0',
      type: 'instance',
      common: { name: 'ping', version: '1.2.3', webComponents: ['webcomponents/ping-device.json'] },
      native: { token: 'T', host: 'x', pass: 'enc' },
      protectedNative: ['token'],
      encryptedNative: ['pass'],
    },
    'system.adapter.web.0': { _id: 'system.adapter.web.0', type: 'instance', common: { name: 'web', version: '10.0.2' }, native: {} },
  };
  const denied = (options, id) => options?.user === 'system.user.anna' && id.startsWith('secret.');
  const calls = { subscribe: [], unsubscribe: [], objSubscribe: [], sendTo: [], writes: [], history: [] };
  const adapter = {
    calls,
    states,
    getForeignStateAsync: async (id, options) => {
      if (denied(options, id)) {
        throw new Error('permissionError');
      }
      return states[id] ?? null;
    },
    setForeignStateAsync: async (id, state, options) => {
      if (options?.user === 'system.user.anna' && !id.startsWith('light.')) {
        throw new Error('permissionError');
      }
      calls.writes.push([id, state, options]);
    },
    getForeignObjectAsync: async (id, options) => {
      if (denied(options, id)) {
        throw new Error('permissionError');
      }
      return objects[id] ?? null;
    },
    getObjectViewAsync: async (_design, type, { startkey, endkey }) => ({
      rows: Object.values(objects)
        .filter((o) => o.type === type && o._id >= startkey && o._id <= endkey)
        .map((o) => ({ id: o._id, value: o })),
    }),
    subscribeForeignStatesAsync: async (ids) => calls.subscribe.push(ids),
    unsubscribeForeignStatesAsync: async (ids) => calls.unsubscribe.push(ids),
    subscribeForeignObjectsAsync: async (pattern) => calls.objSubscribe.push(pattern),
    unsubscribeForeignObjectsAsync: async () => {},
    sendToAsync: async (instance, command, data, options) => {
      calls.sendTo.push([instance, command, data, options]);
      if (command === 'slow') {
        throw new Error('Timeout exceeded');
      }
      return { answer: data };
    },
    getHistory: (id, options, cb) => {
      calls.history.push([id, options]);
      cb(null, [{ val: 1, ts: 1 }]);
    },
  };
  return adapter;
}

/** What the groups of the users allow: anna may do everything, viewer may only read, nobody nothing. */
const GROUP_RIGHTS = {
  'system.user.anna': { state: ['read', 'write'], object: ['read', 'list'] },
  'system.user.viewer': { state: ['read'], object: ['read', 'list'] },
  'system.user.nobody': { state: [], object: [] },
};

const rights = {
  isAdministrator: async (user) => user === 'system.user.admin',
  maySendTo: async (user) => user === 'system.user.admin',
  mayAccess: async (user, kind, operation) => user === 'system.user.admin' || Boolean(GROUP_RIGHTS[user]?.[kind]?.includes(operation)),
};

function bridgeWith(adapter = fakeAdapter()) {
  const stateSubscriptions = new SubscriptionCounter(
    (ids) => adapter.subscribeForeignStatesAsync(ids),
    (ids) => adapter.unsubscribeForeignStatesAsync(ids),
  );
  return { adapter, stateSubscriptions, bridge: new WebComponentBridge({ adapter, rights, stateSubscriptions }) };
}

/** A fake WebSocket that records what is sent. */
function fakeSocket() {
  const sent = [];
  return { readyState: 1, sent, send: (data) => sent.push(JSON.parse(data)) };
}

const settle = () => new Promise((resolve) => setTimeout(resolve, 120));

test('subscriptions with several holders are made once and ended after the last holder', async () => {
  const calls = [];
  const counter = new SubscriptionCounter(
    async (ids) => calls.push(['sub', ids]),
    async (ids) => calls.push(['unsub', ids]),
  );
  await counter.add(['a', 'b']);
  await counter.add(['b', 'c']);
  await counter.remove(['b', 'x']);
  assert.equal(counter.held('b'), true);
  await counter.remove(['a', 'b']);
  assert.equal(counter.held('b'), false);
  assert.deepEqual(calls, [
    ['sub', ['a', 'b']],
    ['sub', ['c']],
    ['unsub', ['a', 'b']],
  ]);
  // a failed call does not block the ones after it
  const failing = new SubscriptionCounter(
    async () => {
      throw new Error('down');
    },
    async () => {},
  );
  await assert.rejects(failing.add(['a']), /down/);
  await failing.remove(['a']);
});

test('patterns match ids like ioBroker', () => {
  assert.equal(patternTest('ping.0.*')('ping.0.host.alive'), true);
  assert.equal(patternTest('ping.0.*')('ping.1.host'), false);
  assert.equal(patternTest('a.b')('a.b'), true);
  assert.equal(patternTest('a.b')('aXb'), false, 'the dot is no wildcard');
});

test('objects leave the server without their secrets', () => {
  const adapter = fakeAdapter();
  return (async () => {
    const instance = sanitizeObject(await adapter.getForeignObjectAsync('system.adapter.ping.0'));
    assert.deepEqual(instance.native, { host: 'x' });
    assert.deepEqual(sanitizeObject(await adapter.getForeignObjectAsync('system.config')).native, { other: 1 });
    const user = sanitizeObject(await adapter.getForeignObjectAsync('system.user.anna'));
    assert.equal(user.common.password, undefined);
    assert.equal(user.common.externalAuthentication, undefined);
    assert.equal(
      sanitizeObject({ _id: 'system.certificates', native: { certificates: { key: 'PRIVATE' } } }).native.certificates,
      undefined,
    );
    assert.equal(sanitizeObject(null), null);
    // the object of the database is not changed
    assert.equal((await adapter.getForeignObjectAsync('system.config')).native.secret, 'abc');
  })();
});

test('the catalog lists the instances with web components and all instance ids', async () => {
  const { bridge } = bridgeWith();
  assert.deepEqual(await bridge.catalog(), {
    instances: [
      {
        _id: 'system.adapter.ping.0',
        common: { name: 'ping', version: '1.2.3', webComponents: ['webcomponents/ping-device.json'] },
      },
    ],
    allInstances: ['ping.0', 'web.0'],
  });
  assert.deepEqual(await new WebComponentBridge().catalog(), { instances: [], allInstances: [] }, 'without ioBroker: none');
});

test('calls run with the rights of the user', async () => {
  const { bridge, adapter } = bridgeWith();
  assert.deepEqual(await bridge.getState('system.user.anna', 'light.living'), { val: false, ack: true, ts: 1 });
  await assert.rejects(bridge.getState('system.user.anna', 'secret.code'), (err) => err.status === 403);
  assert.equal((await bridge.getState('system.user.admin', 'secret.code')).val, '1234');

  await bridge.setState('system.user.anna', 'light.living', { val: true, ack: false });
  await bridge.setState('system.user.anna', 'light.living', { val: { on: true } });
  await assert.rejects(bridge.setState('system.user.anna', 'secret.code', { val: 1 }), (err) => err.status === 403);
  await assert.rejects(bridge.setState('system.user.anna', 'light.*', { val: 1 }), (err) => err.status === 400);
  await assert.rejects(bridge.setState('system.user.anna', 'light.living', 5), (err) => err.status === 400);
  assert.deepEqual(adapter.calls.writes, [
    ['light.living', { val: true, ack: false }, { user: 'system.user.anna' }],
    ['light.living', { val: '{"on":true}', ack: false }, { user: 'system.user.anna' }],
  ]);

  assert.deepEqual((await bridge.getObject('system.user.anna', 'system.adapter.ping.0')).native, { host: 'x' });
  await assert.rejects(bridge.getObject('system.user.anna', 'secret.code'), (err) => err.status === 403);

  const view = await bridge.objectView('system.user.anna', 'instance', 'system.adapter.', 'system.adapter.香');
  assert.deepEqual(Object.keys(view), ['system.adapter.ping.0', 'system.adapter.web.0']);
  assert.deepEqual(view['system.adapter.ping.0'].native, { host: 'x' });
  await assert.rejects(bridge.objectView('system.user.anna', 'Bad Type'), (err) => err.status === 400);

  assert.deepEqual(
    await bridge.getHistory('system.user.anna', 'light.living', { instance: 'history.0', count: 5, user: 'system.user.admin' }),
    [{ val: 1, ts: 1 }],
  );
  assert.deepEqual(adapter.calls.history, [['light.living', { instance: 'history.0', count: 5 }]], 'no user can be smuggled in');
  await assert.rejects(bridge.getHistory('system.user.anna', 'secret.code', {}), (err) => err.status === 403);
  await assert.rejects(bridge.getHistory('system.user.anna', 'light.living', { instance: '../x' }), (err) => err.status === 400);
});

test('the groups of the user are checked first: js-controller lets anybody write a datapoint without an ACL', async () => {
  const { bridge, adapter } = bridgeWith();
  // the fake adapter (like js-controller for a datapoint without ACL) would let the viewer write
  await assert.rejects(bridge.setState('system.user.viewer', 'light.living', { val: true }), (err) => err.status === 403);
  assert.deepEqual(await bridge.getState('system.user.viewer', 'light.living'), { val: false, ack: true, ts: 1 });
  // only datapoints with an object of the type state can be written, also by an administrator
  await assert.rejects(bridge.setState('system.user.admin', 'light.ghost', { val: true }), (err) => err.status === 404);
  await assert.rejects(bridge.setState('system.user.admin', 'system.config', { val: true }), (err) => err.status === 404);
  assert.deepEqual(adapter.calls.writes, []);
  // a user whose groups grant nothing reads nothing
  await assert.rejects(bridge.getState('system.user.nobody', 'light.living'), (err) => err.status === 403);
  await assert.rejects(bridge.getObject('system.user.nobody', 'light.living'), (err) => err.status === 403);
  await assert.rejects(bridge.objectView('system.user.nobody', 'instance'), (err) => err.status === 403);
  await assert.rejects(bridge.getHistory('system.user.nobody', 'light.living', {}), (err) => err.status === 403);
});

test('sendTo needs the sendto right and gives up after a timeout', async () => {
  const { bridge, adapter } = bridgeWith();
  await assert.rejects(bridge.sendTo('system.user.anna', 'ping.0', 'ping', { ip: 'x' }), (err) => err.status === 403);
  assert.deepEqual(await bridge.sendTo('system.user.admin', 'ping.0', 'ping', { ip: 'x' }), { answer: { ip: 'x' } });
  assert.equal(adapter.calls.sendTo.length, 1);
  assert.equal(adapter.calls.sendTo[0][3].user, 'system.user.admin', 'the instance learns the user');
  await assert.rejects(bridge.sendTo('system.user.admin', 'ping.0', 'slow'), (err) => err.status === 504);
  await assert.rejects(bridge.sendTo('system.user.admin', 'not an instance', 'x'), (err) => err.status === 400);
  await assert.rejects(new WebComponentBridge().sendTo(undefined, 'ping.0', 'x'), (err) => err.status === 503);
});

test('subscriptions push only what the user may read and end with the connection', async () => {
  const { bridge, adapter, stateSubscriptions } = bridgeWith();
  const anna = fakeSocket();
  bridge.connect(anna, 'system.user.anna');
  assert.equal(bridge.message(anna, { t: 'radar' }), false, 'other messages are not the bridge’s');
  bridge.message(anna, { t: 'wc', op: 'sub', ids: ['light.living', 'secret.code', 'ping.0.*', '*', 42] });
  await settle();
  assert.deepEqual(adapter.calls.subscribe, [['light.living', 'secret.code', 'ping.0.*']], 'not `*`, not a number');
  // the current value of what anna may read came right away
  assert.deepEqual(anna.sent, [{ t: 'wcStates', states: { 'light.living': { val: false, ack: true, ts: 1 } } }]);

  bridge.onStateChange('light.living', { val: true, ack: true, ts: 2 });
  bridge.onStateChange('secret.code', { val: '9999', ack: true, ts: 2 });
  bridge.onStateChange('ping.0.host.alive', { val: false, ack: true, ts: 2 });
  bridge.onStateChange('other.state', { val: 1, ack: true, ts: 2 });
  await settle();
  assert.deepEqual(anna.sent.at(-1), {
    t: 'wcStates',
    states: { 'light.living': { val: true, ack: true, ts: 2 }, 'ping.0.host.alive': { val: false, ack: true, ts: 2 } },
  });
  assert.equal(anna.sent.length, 2);

  // the configuration holds light.living as well: anna's unsubscribe keeps it
  await stateSubscriptions.add(['light.living']);
  bridge.message(anna, { t: 'wc', op: 'unsub', ids: ['light.living'] });
  await settle();
  assert.deepEqual(adapter.calls.unsubscribe, []);
  bridge.onStateChange('light.living', { val: false, ack: true, ts: 3 });
  await settle();
  assert.equal(anna.sent.length, 2, 'unsubscribed');

  bridge.disconnect(anna);
  await settle();
  assert.deepEqual(adapter.calls.unsubscribe, [['secret.code', 'ping.0.*']]);
  assert.equal(stateSubscriptions.held('light.living'), true);
});

test('object subscriptions push changes without secrets, and deletions', async () => {
  const { bridge, adapter } = bridgeWith();
  const anna = fakeSocket();
  bridge.connect(anna, 'system.user.anna');
  bridge.message(anna, { t: 'wc', op: 'objSub', ids: ['system.adapter.ping.0', 'secret.code'] });
  await settle();
  assert.deepEqual(adapter.calls.objSubscribe, ['system.adapter.ping.0', 'secret.code']);
  bridge.onObjectChange('system.adapter.ping.0', await adapter.getForeignObjectAsync('system.adapter.ping.0'));
  bridge.onObjectChange('secret.code', { _id: 'secret.code', type: 'state', common: {}, native: {} });
  bridge.onObjectChange('secret.code', null);
  await settle();
  assert.equal(anna.sent.length, 2);
  assert.deepEqual(anna.sent[0].obj.native, { host: 'x' });
  assert.deepEqual(anna.sent[1], { t: 'wcObject', id: 'secret.code', obj: null });
  bridge.stop();
});

test('the routes answer with the user of the request', async (t) => {
  const { bridge } = bridgeWith();
  const app = express();
  app.use(express.json());
  app.use(localizeResponses());
  registerWebComponentRoutes(app, { bridge, userOf: (req) => `system.user.${req.get('x-user')}` });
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

  assert.equal((await (await call('anna', 'GET', '/api/webcomponents')).json()).instances.length, 1);
  assert.deepEqual(await (await call('anna', 'GET', '/api/wc/state?id=light.living')).json(), { state: { val: false, ack: true, ts: 1 } });
  const refused = await call('anna', 'GET', '/api/wc/state?id=secret.code');
  assert.equal(refused.status, 403);
  assert.ok((await refused.json()).error);
  assert.equal((await call('anna', 'POST', '/api/wc/state', { id: 'light.living', state: { val: true } })).status, 200);
  assert.equal((await call('anna', 'GET', '/api/wc/object?id=system.config')).status, 200);
  assert.equal((await call('anna', 'GET', '/api/wc/view?type=instance')).status, 200);
  const history = await call('anna', 'GET', `/api/wc/history?id=light.living&options=${encodeURIComponent('{"count":5}')}`);
  assert.deepEqual(await history.json(), { result: [{ val: 1, ts: 1 }] });
  assert.equal((await call('anna', 'GET', '/api/wc/history?id=light.living&options=%7Bbroken')).status, 400);
  assert.equal((await call('anna', 'POST', '/api/wc/sendto', { instance: 'ping.0', command: 'x' })).status, 403);
  assert.deepEqual(await (await call('admin', 'POST', '/api/wc/sendto', { instance: 'ping.0', command: 'x', data: 1 })).json(), {
    result: { answer: 1 },
  });
});
