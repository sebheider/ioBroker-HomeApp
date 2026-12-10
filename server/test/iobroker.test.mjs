// The ioBroker state source: subscriptions, reads and writes through the adapter object of ioBroker.web.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { LocalizedError } from '../src/i18n/index.js';
import { IoBrokerSource } from '../src/iobroker.js';
import { fakeAdapter, settle } from './fixtures/fake-adapter.mjs';

const stateObject = (_id, type) => ({ _id, type: 'state', common: { name: _id, type, role: 'state', write: true } });
/**
 * The recorded calls without the loads of the object list.
 *
 * @param {{calls: Array<[string, ...unknown[]]>}} adapter fake adapter (see fixtures/fake-adapter.mjs)
 * @returns {Array<[string, ...unknown[]]>} the recorded calls except `view`
 */
const stateCalls = (adapter) => adapter.calls.filter(([kind]) => kind !== 'view');

test('subscribes and reads only the wanted ids and unsubscribes the removed ones', async () => {
  const adapter = fakeAdapter({ states: { 'a.0.x': { val: 1, ts: 10, ack: true }, 'b.0.y': { val: 'on', ts: 20, ack: false } } });
  const source = new IoBrokerSource(adapter);
  source.setIds(['a.0.x', 'b.0.y']);
  await settle();
  assert.deepEqual(stateCalls(adapter), [], 'nothing happens before the start');

  source.start();
  await settle();
  assert.equal(source.connected, true);
  assert.deepEqual(stateCalls(adapter), [
    ['subscribe', ['a.0.x', 'b.0.y']],
    ['getStates', ['a.0.x', 'b.0.y']],
  ]);
  assert.deepEqual(Object.fromEntries(source.states), {
    'a.0.x': { val: 1, ts: 10, ack: true },
    'b.0.y': { val: 'on', ts: 20, ack: false },
  });

  adapter.calls.length = 0;
  source.setIds(['b.0.y', 'c.0.z']);
  await settle();
  assert.deepEqual(stateCalls(adapter), [
    ['unsubscribe', ['a.0.x']],
    ['subscribe', ['c.0.z']],
    ['getStates', ['c.0.z']],
  ]);
  assert.deepEqual([...source.states.keys()], ['b.0.y'], 'a removed id is forgotten, an unknown one has no value');

  adapter.calls.length = 0;
  source.setIds(['c.0.z', 'b.0.y']);
  await settle();
  assert.deepEqual(stateCalls(adapter), [], 'unchanged ids cause no requests');

  source.stop();
  await settle();
  assert.deepEqual(stateCalls(adapter), [['unsubscribe', ['b.0.y', 'c.0.z']]]);
  assert.equal(source.connected, false);
  assert.equal(source.states.size, 0);
});

test('onStateChange keeps only the wanted ids, and only while started', async () => {
  const source = new IoBrokerSource(fakeAdapter());
  const events = [];
  source.on('state', (id, entry) => events.push([id, entry.val]));
  source.setIds(['a.0.x']);
  source.onStateChange('a.0.x', { val: 1, ts: 1 });
  assert.equal(source.states.size, 0, 'ignored before the start');

  source.start();
  await settle();
  // web forwards every change it receives, also of ids other extensions subscribed
  source.onStateChange('other.0.y', { val: 2, ts: 5, ack: true });
  source.onStateChange('a.0.x', null);
  source.onStateChange('a.0.x', { val: 3, ts: 7, ack: 1 });
  assert.deepEqual(events, [['a.0.x', 3]]);
  assert.deepEqual(Object.fromEntries(source.states), { 'a.0.x': { val: 3, ts: 7, ack: true } });

  source.stop();
  source.onStateChange('a.0.x', { val: 4, ts: 9 });
  assert.equal(source.states.size, 0, 'ignored after the stop');
});

test('a change that arrives while an id is read is not overwritten by the older value', async () => {
  const adapter = fakeAdapter({ states: { 'a.0.x': { val: 'old', ts: 1 } } });
  const source = new IoBrokerSource(adapter);
  const read = adapter.getForeignStatesAsync;
  adapter.getForeignStatesAsync = async (ids) => {
    source.onStateChange('a.0.x', { val: 'new', ts: 2 });
    return read(ids);
  };
  source.setIds(['a.0.x']);
  source.start();
  await settle();
  assert.equal(source.states.get('a.0.x').val, 'new');
});

test('set() converts the value to the type of the object and writes with the rights of the user', async () => {
  const adapter = fakeAdapter({
    views: { state: [stateObject('a.0.switch', 'boolean'), stateObject('a.0.level', 'number')] },
    objects: { 'b.0.text': { _id: 'b.0.text', common: { type: 'string' } } },
  });
  const source = new IoBrokerSource(adapter);
  source.start();
  await source.discoveryReady;
  const user = 'system.user.anna';
  await source.set('a.0.switch', 'true', { user });
  await source.set('a.0.level', '42', { user });
  // not in the object list (yet): the type is read from the object
  await source.set('b.0.text', 7, { user });
  await source.set('c.0.unknown', 'x', { user });
  await source.set('a.0.level', 5);
  assert.deepEqual(
    adapter.calls.filter(([kind]) => kind === 'set'),
    [
      ['set', 'a.0.switch', { val: true, ack: false }, { user }],
      ['set', 'a.0.level', { val: 42, ack: false }, { user }],
      ['set', 'b.0.text', { val: '7', ack: false }, { user }],
      ['set', 'c.0.unknown', { val: 'x', ack: false }, { user }],
      ['set', 'a.0.level', { val: 5, ack: false }, undefined],
    ],
  );
});

test("js-controller's permissionError becomes a 403 with a hint, other errors pass through", async () => {
  const adapter = fakeAdapter();
  const source = new IoBrokerSource(adapter);
  source.start();
  for (const denied of [new Error('permissionError'), 'permissionError']) {
    adapter.setError = denied;
    await assert.rejects(source.set('a.0.x', 1, { user: 'system.user.anna' }), (err) => {
      assert.ok(err instanceof LocalizedError);
      assert.equal(err.status, 403);
      assert.match(err.text.format('de'), /Keine Schreibberechtigung/);
      assert.equal(err.cause, denied);
      return true;
    });
  }
  const other = new Error('database offline');
  adapter.setError = other;
  await assert.rejects(source.set('a.0.x', 1), (err) => err === other);
});

test('checkWriteAccess: administrators may write everything, other users get the verdict of the object ACL', async () => {
  const adminAcl = { owner: 'system.user.admin', ownerGroup: 'system.group.administrator' };
  const adapter = fakeAdapter({
    groups: {
      'system.group.administrator': { _id: 'system.group.administrator', common: { members: ['system.user.admin', 'system.user.boss'] } },
      'system.group.user': { _id: 'system.group.user', common: { members: ['system.user.anna'], acl: { state: { write: true } } } },
      'system.group.guests': { _id: 'system.group.guests', common: { members: ['system.user.guest'], acl: { state: { write: false } } } },
    },
    objects: {
      'a.0.open': { _id: 'a.0.open', acl: { ...adminAcl, state: 0x666 } },
      'a.0.locked': { _id: 'a.0.locked', acl: { ...adminAcl, state: 0x664 } },
      'a.0.free': { _id: 'a.0.free' },
    },
  });
  const source = new IoBrokerSource(adapter);
  const ids = ['a.0.open', 'a.0.locked', 'a.0.free', 'a.0.missing'];
  const verdicts = (check) => check.items.map((item) => [item.id, item.found, item.writable, item.reason]);

  const boss = await source.checkWriteAccess(ids, 'system.user.boss');
  assert.deepEqual(adapter.calls[0], ['getObjects', 'system.group.*', 'group']);
  assert.deepEqual([boss.userId, boss.groups, boss.groupsAllowWrite], ['system.user.boss', ['system.group.administrator'], true]);
  assert.deepEqual(verdicts(boss), [
    ['a.0.open', true, true, 'admin'],
    ['a.0.locked', true, true, 'admin'],
    ['a.0.free', true, true, 'admin'],
    ['a.0.missing', false, true, 'admin'],
  ]);
  assert.equal(
    verdicts(await source.checkWriteAccess(['a.0.locked'], 'system.user.admin'))[0][2],
    true,
    'the admin user without any group',
  );

  const anna = await source.checkWriteAccess(ids, 'system.user.anna');
  assert.deepEqual([anna.groups, anna.groupsAllowWrite], [['system.group.user'], true]);
  assert.deepEqual(verdicts(anna), [
    ['a.0.open', true, true, 'others'],
    ['a.0.locked', true, false, 'others'],
    ['a.0.free', true, true, 'no-acl'],
    ['a.0.missing', false, true, 'no-acl'],
  ]);
  assert.deepEqual(anna.items[1], {
    id: 'a.0.locked',
    found: true,
    owner: 'system.user.admin',
    ownerGroup: 'system.group.administrator',
    state: 0x664,
    writable: false,
    reason: 'others',
  });

  const guest = await source.checkWriteAccess(['a.0.open'], 'system.user.guest');
  assert.deepEqual([guest.groupsAllowWrite, verdicts(guest)], [false, [['a.0.open', true, false, 'groups']]]);
});

test('without an adapter start() reports that ioBroker is unavailable and writes are refused', async () => {
  const source = new IoBrokerSource();
  let changes = 0;
  source.on('connection', () => changes++);
  source.setIds(['a.0.x']);
  source.start();
  assert.equal(changes, 1);
  assert.equal(source.connected, false);
  assert.match(source.error.format('de'), /ioBroker ist nicht verfügbar/);
  assert.deepEqual(source.status(), { connected: false, error: source.error, objects: 0 });
  await assert.rejects(source.set('a.0.x', 1, { user: 'system.user.admin' }), { status: 503 });
  await assert.rejects(source.checkWriteAccess(['a.0.x'], 'system.user.admin'), { status: 503 });
  assert.equal(await source.read('a.0.x'), undefined);
  await source.refreshObjects({ force: true });
  assert.deepEqual(source.search(''), []);
  source.stop();

  // with an adapter, writing needs a started source as well
  await assert.rejects(new IoBrokerSource(fakeAdapter()).set('a.0.x', 1), { status: 503 });
});
