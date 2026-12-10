/**
 * Timers of the server: every module schedules through the functions of this file instead of the global
 * setTimeout/setInterval functions, plus a few helpers built on them.
 *
 * Why: an ioBroker adapter has to cancel all of its timers when it is unloaded – a timer that outlives the
 * adapter runs code of an instance that is gone (and keeps the process busy). The adapter object therefore
 * offers setTimeout/setInterval and the matching clear functions, and cancels the timers made with them
 * itself on unload; the repository checker of ioBroker reports every call of the plain global functions
 * in the sources. HomeApp runs inside ioBroker.web (lib/web.js): app/runtime.js registers the adapter object
 * web gave the extension with {@link useAdapterTimers} while the app runs, and the functions below hand
 * every timer to it. Outside ioBroker – the development server (scripts/dev-server.mjs), the tests – no
 * adapter is registered and the global timers are used. They are looked up on every call, so the fake timers
 * of node:test (`mock.timers`) keep working. The modules still cancel their own timers in stop(); the adapter
 * is the safety net for everything that is left over.
 *
 * Call them through the namespace – `import * as timers from './util/timers.js'`, then `timers.setTimeout`
 * etc.: the checker reports any setTimeout call without an object in front, even of an imported function.
 *
 * Helpers: one-shot timers that are cancelled together ({@link addTimeout}), the pauses of an exponential
 * back-off ({@link nextDelay}) and a pause as a promise ({@link delay}). The connection classes (ioBroker,
 * printer, Spotify …) keep their pending timers in one Set so that `stop()` can cancel every retry at once –
 * otherwise a stopped source could reconnect behind the user's back.
 */

/**
 * The timer functions of the ioBroker adapter object (`ioBroker.Adapter` has them). While the adapter is
 * stopping, its setTimeout/setInterval schedule nothing and return undefined.
 *
 * @typedef {object} TimerAdapter
 * @property {(fn: () => void, ms: number) => unknown} setTimeout
 * @property {(handle: unknown) => void} clearTimeout
 * @property {(fn: () => void, ms: number) => unknown} setInterval
 * @property {(handle: unknown) => void} clearInterval
 */

/** @type {TimerAdapter|null} the adapter the timers run through (null: the global timers) */
let adapter = null;

/**
 * The adapter that created a handle. A handle has to be cleared by the adapter that made it – also after
 * the registration changed – because the adapter keeps its own list of the running timers. Node.js handles
 * are objects (weakly referenced, so a fired or cleared timer is not kept alive); a primitive handle (other
 * implementations) is kept in a Map until its timer fired or was cleared.
 */
const objectOwners = new WeakMap();
const primitiveOwners = new Map();

const isObject = (handle) => (typeof handle === 'object' && handle !== null) || typeof handle === 'function';

/**
 * Notes that `owner` created `handle` (nothing for a missing handle: the adapter scheduled nothing).
 *
 * @param {unknown} handle timer handle returned by the adapter
 * @param {TimerAdapter} owner adapter that created the timer
 */
function remember(handle, owner) {
  if (isObject(handle)) {
    objectOwners.set(handle, owner);
  } else if (handle != null) {
    primitiveOwners.set(handle, owner);
  }
  return handle;
}

/**
 * Removes and returns the adapter that created `handle` (undefined: a global timer or an unknown handle).
 *
 * @param {unknown} handle timer handle
 */
function forget(handle) {
  const owners = isObject(handle) ? objectOwners : primitiveOwners;
  const owner = owners.get(handle);
  owners.delete(handle);
  return owner;
}

/**
 * Lets the timers created from now on run through `timerAdapter`, so the adapter cancels them when it is
 * unloaded; null (or an object without the four timer functions) switches back to the global timers. Timers
 * that are already running stay with their source and are still cleared there.
 *
 * @param {TimerAdapter|null} timerAdapter
 */
export function useAdapterTimers(timerAdapter) {
  const complete = ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'].every(
    (name) => typeof timerAdapter?.[name] === 'function',
  );
  adapter = complete ? timerAdapter : null;
}

/**
 * The setTimeout of the registered adapter, else the global one. The arguments reach `fn` through a closure,
 * so they do not depend on the adapter passing them on.
 *
 * @template {unknown[]} A
 * @param {(...args: A) => void} fn
 * @param {number} ms
 * @param {A} args
 * @returns {unknown} the handle for {@link clearTimer}; undefined if the adapter is stopping (nothing scheduled)
 */
function startTimer(fn, ms, ...args) {
  const owner = adapter;
  if (!owner) {
    return globalThis.setTimeout(fn, ms, ...args);
  }
  const handle = owner.setTimeout(() => {
    forget(handle);
    fn(...args);
  }, ms);
  return remember(handle, owner);
}

/**
 * The clearTimeout of the source that created the handle; ignores missing handles.
 *
 * @param {unknown} handle
 */
function clearTimer(handle) {
  if (handle == null) {
    return;
  }
  const owner = forget(handle);
  if (owner) {
    owner.clearTimeout(handle);
  } else {
    globalThis.clearTimeout(handle);
  }
}

/**
 * The setInterval of the registered adapter, else the global one (see {@link startTimer}).
 *
 * @template {unknown[]} A
 * @param {(...args: A) => void} fn
 * @param {number} ms
 * @param {A} args
 * @returns {unknown} the handle for {@link clearRepeat}; undefined if the adapter is stopping (nothing scheduled)
 */
function startRepeat(fn, ms, ...args) {
  const owner = adapter;
  if (!owner) {
    return globalThis.setInterval(fn, ms, ...args);
  }
  const handle = owner.setInterval(() => fn(...args), ms);
  return remember(handle, owner);
}

/**
 * The clearInterval of the source that created the handle; ignores missing handles.
 *
 * @param {unknown} handle
 */
function clearRepeat(handle) {
  if (handle == null) {
    return;
  }
  const owner = forget(handle);
  if (owner) {
    owner.clearInterval(handle);
  } else {
    globalThis.clearInterval(handle);
  }
}

// exported under the familiar names but declared under others: functions declared with these names would be
// reported by the repository checker as well
export { startTimer as setTimeout, clearTimer as clearTimeout, startRepeat as setInterval, clearRepeat as clearInterval };

/**
 * Lets a timer not keep the process alive (Node.js `unref()`), if the handle supports it – the handle is
 * missing while the adapter is stopping. Returns the handle.
 *
 * @template T
 * @param {T} handle
 * @returns {T}
 */
export function unref(handle) {
  if (typeof handle?.unref === 'function') {
    handle.unref();
  }
  return handle;
}

/**
 * A pause: resolves after `ms` (through {@link startTimer}, so the adapter cancels it on unload). Replaces
 * hand-made sleep helpers. While the adapter is stopping, or when it cancels the timer on unload, the promise
 * never settles: the waiting code simply does not continue, as with any other cancelled timer.
 *
 * @param {number} ms
 * @returns {Promise<void>}
 */
export function delay(ms) {
  return new Promise((resolve) => {
    startTimer(resolve, ms);
  });
}

/**
 * Runs `fn` once after `ms` and keeps the timer in `timers` until then, so {@link clearTimeouts} can
 * cancel everything that is still pending (e.g. when a source stops).
 *
 * @param {Set<unknown>} timers
 * @param {() => void} fn
 * @param {number} ms
 */
export function addTimeout(timers, fn, ms) {
  const t = startTimer(() => {
    timers.delete(t);
    fn();
  }, ms);
  if (t != null) {
    timers.add(t);
  }
}

/**
 * Cancels every pending timer of `timers` (see {@link addTimeout}).
 *
 * @param {Set<unknown>} timers handles collected by {@link addTimeout}
 */
export function clearTimeouts(timers) {
  for (const t of timers) {
    clearTimer(t);
  }
  timers.clear();
}

/**
 * Next pause of an exponential back-off: `initial` first, then doubled up to `max`.
 *
 * @param {number} previous the previous pause (0 or nothing before the first retry)
 * @param {number} initial
 * @param {number} max
 * @returns {number}
 */
export const nextDelay = (previous, initial, max) => Math.min(max, previous ? previous * 2 : initial);
