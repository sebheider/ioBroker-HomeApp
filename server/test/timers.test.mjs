import assert from 'node:assert/strict';
import { afterEach, test } from 'node:test';
import * as timers from '../src/util/timers.js';

/** Adapter double: records the calls and keeps the scheduled callbacks, which the tests fire by hand. */
function fakeAdapter() {
  const calls = [];
  const scheduled = new Map();
  let next = 0;
  const set = (kind) => (fn, ms) => {
    const handle = { id: ++next };
    scheduled.set(handle, fn);
    calls.push([`set${kind}`, ms]);
    return handle;
  };
  const clear = (kind) => (handle) => {
    scheduled.delete(handle);
    calls.push([`clear${kind}`, handle.id]);
  };
  return {
    calls,
    scheduled,
    setTimeout: set('Timeout'),
    clearTimeout: clear('Timeout'),
    setInterval: set('Interval'),
    clearInterval: clear('Interval'),
  };
}

afterEach(() => timers.useAdapterTimers(null));

test('timers run through the registered adapter and are cleared there, also after the reset', () => {
  const adapter = fakeAdapter();
  timers.useAdapterTimers(adapter);
  const seen = [];
  const timeout = timers.setTimeout((a, b) => seen.push(a + b), 500, 1, 2);
  const interval = timers.setInterval(() => seen.push('tick'), 1000);
  assert.deepEqual(adapter.calls, [
    ['setTimeout', 500],
    ['setInterval', 1000],
  ]);
  adapter.scheduled.get(timeout)();
  adapter.scheduled.get(interval)();
  assert.deepEqual(seen, [3, 'tick']);

  timers.useAdapterTimers(null);
  timers.clearInterval(interval);
  assert.deepEqual(adapter.calls.at(-1), ['clearInterval', interval.id]);
});

test('a stopping adapter schedules nothing, and the missing handle is harmless', () => {
  timers.useAdapterTimers({ ...fakeAdapter(), setTimeout: () => undefined });
  const handle = timers.setTimeout(() => assert.fail('must not run'), 10);
  assert.equal(handle, undefined);
  assert.equal(timers.unref(handle), undefined);
  timers.clearTimeout(handle);
});

test('without an adapter the global timers are used, and their handles are cleared there', (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const adapter = fakeAdapter();
  const seen = [];
  const early = timers.setTimeout(() => seen.push('early'), 100);
  timers.useAdapterTimers(adapter);
  timers.clearTimeout(early);
  timers.useAdapterTimers(null);
  timers.setTimeout(() => seen.push('global'), 100);
  // an object without the timer functions is no adapter
  timers.useAdapterTimers({ log: {} });
  timers.setTimeout(() => seen.push('fallback'), 100);
  t.mock.timers.tick(100);
  assert.deepEqual(seen, ['global', 'fallback']);
  assert.deepEqual(adapter.calls, []);
});

test('delay resolves after the pause, through the adapter while one is registered', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  let done = false;
  const pause = timers.delay(50).then(() => (done = true));
  t.mock.timers.tick(49);
  await Promise.resolve();
  assert.equal(done, false);
  t.mock.timers.tick(1);
  await pause;

  const adapter = fakeAdapter();
  timers.useAdapterTimers(adapter);
  const adapterPause = timers.delay(20);
  assert.deepEqual(adapter.calls, [['setTimeout', 20]]);
  [...adapter.scheduled.values()][0]();
  await adapterPause;
});
