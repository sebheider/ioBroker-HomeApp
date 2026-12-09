/**
 * Timer helpers: one-shot timers that are cancelled together, and the pauses of an exponential back-off.
 *
 * The connection classes (ioBroker, printer, Spotify …) keep all their pending timers in one Set so that
 * `stop()` can cancel every retry at once – otherwise a stopped source could reconnect behind the user's back.
 */

/**
 * Runs `fn` once after `ms` and keeps the timer in `timers` until then, so {@link clearTimeouts} can
 * cancel everything that is still pending (e.g. when a source stops).
 * @param {Set<ReturnType<typeof setTimeout>>} timers
 * @param {() => void} fn
 * @param {number} ms
 */
export function addTimeout(timers, fn, ms) {
  const t = setTimeout(() => {
    timers.delete(t);
    fn();
  }, ms);
  timers.add(t);
}

/** Cancels every pending timer of `timers` (see {@link addTimeout}). */
export function clearTimeouts(timers) {
  for (const t of timers) clearTimeout(t);
  timers.clear();
}

/**
 * Next pause of an exponential back-off: `initial` first, then doubled up to `max`.
 * @param {number} previous the previous pause (0 or nothing before the first retry)
 * @param {number} initial
 * @param {number} max
 * @returns {number}
 */
export const nextDelay = (previous, initial, max) => Math.min(max, previous ? previous * 2 : initial);
