/**
 * Subscriptions with several holders.
 *
 * web gives every extension its own subscriptions, but within one extension a pattern subscribed twice is held
 * once: the first `unsubscribe…()` ends it (see WEB-EXTENSIONS-HOWTO.md of ioBroker.web, "Subscriptions"). The
 * configuration (iobroker.js) and the web components (webcomponents/bridge.js) may subscribe the same datapoint,
 * so they count their holders here: the database subscription is made for the first holder and ended after the
 * last one.
 */

/** Counts the holders of patterns and subscribes / unsubscribes them on the first / last one. */
export class SubscriptionCounter {
  /** @type {(patterns: string[]) => Promise<unknown>} */
  #subscribe;
  /** @type {(patterns: string[]) => Promise<unknown>} */
  #unsubscribe;
  /** pattern -> number of holders */
  #counts = new Map();
  /** The database calls run one after the other, in the order of the changes. */
  #queue = Promise.resolve();

  /**
   * @param {(patterns: string[]) => Promise<unknown>} subscribe subscribes patterns in the database
   * @param {(patterns: string[]) => Promise<unknown>} unsubscribe ends their subscriptions
   */
  constructor(subscribe, unsubscribe) {
    this.#subscribe = subscribe;
    this.#unsubscribe = unsubscribe;
  }

  /**
   * One more holder for each pattern; the ones nobody held before are subscribed.
   *
   * @param {Iterable<string>} patterns
   * @returns {Promise<void>} resolves when the patterns are subscribed (rejects if that failed)
   */
  add(patterns) {
    const first = [];
    for (const pattern of new Set(patterns)) {
      const count = this.#counts.get(pattern) ?? 0;
      this.#counts.set(pattern, count + 1);
      if (count === 0) {
        first.push(pattern);
      }
    }
    return this.#run(first.length ? () => this.#subscribe(first) : null);
  }

  /**
   * One holder less for each pattern; the ones nobody holds any more are unsubscribed. Patterns that are not
   * held are ignored.
   *
   * @param {Iterable<string>} patterns
   * @returns {Promise<void>} resolves when the subscriptions are ended (rejects if that failed)
   */
  remove(patterns) {
    const last = [];
    for (const pattern of new Set(patterns)) {
      const count = this.#counts.get(pattern) ?? 0;
      if (count === 1) {
        this.#counts.delete(pattern);
        last.push(pattern);
      } else if (count > 1) {
        this.#counts.set(pattern, count - 1);
      }
    }
    return this.#run(last.length ? () => this.#unsubscribe(last) : null);
  }

  /**
   * Whether anybody holds `pattern`.
   *
   * @param {string} pattern
   * @returns {boolean}
   */
  held(pattern) {
    return this.#counts.has(pattern);
  }

  /**
   * Queues a database call (or nothing) behind the earlier ones.
   *
   * @param {(() => Promise<unknown>)|null} task
   * @returns {Promise<void>} settles with the task; a failure does not stop the queue
   */
  #run(task) {
    const result = this.#queue.then(async () => {
      if (task) {
        await task();
      }
    });
    this.#queue = result.catch(() => {});
    return result;
  }
}
