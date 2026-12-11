import { test } from 'node:test';
import assert from 'node:assert/strict';
import { setLocale } from '../src/lib/i18n.ts';
import { createHostSocket, hostLanguage, patternTest } from '../src/lib/webComponents/hostSocket.ts';
import { condition, elementSettings, formValues, parseSettings } from '../src/lib/webComponents/settings.ts';
import { WIDGETS, addWidget, scalesContent, webComponentCells } from '../src/lib/widgets.ts';

/** A host socket on a fake push channel and fake routes; records what it sends and calls. */
function fakeSocket() {
  const sent = [];
  const calls = [];
  let listener = null;
  let open = false;
  const socket = createHostSocket({
    listen: (l) => (listener = l),
    send: (msg) => {
      if (!open) return false;
      sent.push(msg);
      return true;
    },
    calls: {
      getState: async (id) => (calls.push(['getState', id]), { val: 1, ack: true, ts: 1 }),
      setState: async (id, state) => calls.push(['setState', id, state]),
      getObject: async (id) => (calls.push(['getObject', id]), { _id: id }),
      objectView: async (type, start, end) => (calls.push(['view', type, start, end]), {}),
      history: async (id, options) => (calls.push(['history', id, options]), []),
      sendTo: async (instance, command, data) => (calls.push(['sendTo', instance, command, data]), { ok: true }),
    },
  });
  return {
    socket,
    sent,
    calls,
    open() {
      open = true;
      listener.open();
    },
    push: (msg) => listener.message(msg),
  };
}

test('a pattern is subscribed once at the server, whatever the number of callbacks, and again on a new socket', async () => {
  const f = fakeSocket();
  const a = () => {};
  const b = () => {};
  // before the socket is open nothing is sent; opening sends everything
  await f.socket.subscribeState(['x.1', 'x.2'], a);
  assert.deepEqual(f.sent, []);
  f.open();
  assert.deepEqual(f.sent, [{ t: 'wc', op: 'sub', ids: ['x.1', 'x.2'] }]);
  await f.socket.subscribeState('x.1', b);
  assert.equal(f.sent.length, 1, 'x.1 is subscribed already');
  f.socket.unsubscribeState('x.1', a);
  assert.equal(f.sent.length, 1, 'b still holds x.1');
  f.socket.unsubscribeState('x.1', b);
  f.socket.unsubscribeState('x.2');
  assert.deepEqual(f.sent.slice(1), [
    { t: 'wc', op: 'unsub', ids: ['x.1'] },
    { t: 'wc', op: 'unsub', ids: ['x.2'] },
  ]);
  // a reconnect subscribes what is left
  await f.socket.subscribeObject('system.adapter.ping.0', () => {});
  f.open();
  assert.deepEqual(f.sent.at(-1), { t: 'wc', op: 'objSub', ids: ['system.adapter.ping.0'] });
});

test('pushed states reach the callbacks of matching patterns; a failing callback does not stop the others', async () => {
  const f = fakeSocket();
  f.open();
  const got = [];
  await f.socket.subscribeState('ping.0.*', () => {
    throw new Error('broken component');
  });
  await f.socket.subscribeState('ping.0.*', (id, state) => got.push(['pattern', id, state.val]));
  await f.socket.subscribeState('ping.0.host', (id, state) => got.push(['exact', id, state.val]));
  const error = console.error;
  console.error = () => {};
  try {
    f.push({ t: 'wcStates', states: { 'ping.0.host': { val: true }, 'other.0.x': { val: 1 } } });
  } finally {
    console.error = error;
  }
  assert.deepEqual(got, [
    ['pattern', 'ping.0.host', true],
    ['exact', 'ping.0.host', true],
  ]);
  const objects = [];
  await f.socket.subscribeObject('system.adapter.ping.0', (id, obj) => objects.push([id, obj]));
  f.push({ t: 'wcObject', id: 'system.adapter.ping.0', obj: null });
  assert.deepEqual(objects, [['system.adapter.ping.0', null]]);
  assert.equal(await f.socket.unsubscribeObject('system.adapter.ping.0'), undefined, 'returns a promise');
});

test('single calls go to the routes; setState takes a value or {val, ack}', async () => {
  const f = fakeSocket();
  assert.equal(await f.socket.getState('ping.0.*'), null, 'a pattern has no value');
  assert.deepEqual(await f.socket.getState('ping.0.host'), { val: 1, ack: true, ts: 1 });
  await f.socket.setState('a', 5);
  await f.socket.setState('a', { val: 'on', ack: true });
  await f.socket.setState('a', false, true);
  await f.socket.setState('a', [1, 2]);
  assert.deepEqual(await f.socket.sendTo('ping.0', 'ping', { ip: 'x' }), { ok: true });
  await f.socket.getHistory('a', { count: 5 });
  await f.socket.getObjectViewSystem('instance', 'system.adapter.', 'system.adapter.香');
  assert.deepEqual(f.calls, [
    ['getState', 'ping.0.host'],
    ['setState', 'a', { val: 5, ack: false }],
    ['setState', 'a', { val: 'on', ack: true }],
    ['setState', 'a', { val: false, ack: true }],
    ['setState', 'a', { val: [1, 2], ack: false }],
    ['sendTo', 'ping.0', 'ping', { ip: 'x' }],
    ['history', 'a', { count: 5 }],
    ['view', 'instance', 'system.adapter.', 'system.adapter.香'],
  ]);
});

test('the components get the app language if ioBroker knows it', () => {
  setLocale('de');
  assert.equal(hostLanguage(), 'de');
  setLocale('en');
  assert.equal(hostLanguage(), 'en');
  assert.equal(patternTest('a.*')('a.b.c'), true);
  assert.equal(patternTest('a.b')('axb'), false);
});

const manifest = {
  manifestVersion: 1,
  tag: 'iob-test-tile',
  name: 'Test',
  settings: {
    type: 'tabs',
    items: {
      main: {
        type: 'panel',
        items: {
          instance: { type: 'instance', adapter: 'ping', default: 'ping.0' },
          count: { type: 'number', default: 3 },
          compact: { type: 'checkbox', default: false },
          size: { type: 'select', options: [{ value: 6, label: 'six' }] },
          head: { type: 'header', text: 'x' },
        },
      },
      extra: { type: 'panel', items: { label: { type: 'text' } } },
    },
  },
};

test('settings: stored as JSON, typed for the element, defaults of the manifest', () => {
  assert.deepEqual(parseSettings(''), {});
  assert.deepEqual(parseSettings('{broken'), {});
  assert.deepEqual(parseSettings('[1]'), {});
  const stored = parseSettings('{"count":"7","compact":true,"size":6}');
  assert.deepEqual(formValues(manifest, stored), { instance: 'ping.0', count: '7', compact: true, size: 6 });
  assert.deepEqual(elementSettings(manifest, stored), { instance: 'ping.0', count: 7, compact: true, size: '6' });
});

test('conditions of the manifest are expressions over the values; a broken one is false', () => {
  assert.equal(condition('data.type === "current"', { type: 'current' }), true);
  assert.equal(condition('data.type === "current"', { type: 'daily' }), false);
  assert.equal(condition('data.(', {}), false);
  assert.equal(condition(undefined, {}), false);
});

test('a web component widget: size from the manifest, no content scaling', () => {
  assert.deepEqual(webComponentCells(undefined, true), WIDGETS.webComponent.size);
  assert.deepEqual(webComponentCells({ width: 160, height: 160 }, false), [2, 2]);
  assert.deepEqual(webComponentCells({ width: 160, height: 160 }, true), [2, 3], 'the frame needs room');
  assert.deepEqual(webComponentCells({ width: 380, height: 190 }, true), [4, 3]);
  assert.deepEqual(webComponentCells({ width: 5000, height: 5000 }, true), [12, 24]);
  const [w] = addWidget([], 'webComponent', { component: 'iob-ping-device', name: 'Ping' }, [2, 2]);
  assert.deepEqual(w.options, { component: 'iob-ping-device', name: 'Ping', settings: '', title: '', frame: true });
  assert.equal(scalesContent(w), false);
});
