/**
 * A stand-in for the adapter object ioBroker.web hands its extensions: only the async methods IoBrokerSource
 * (src/iobroker.js) uses, backed by plain objects. Every call is recorded in `calls`.
 *
 * @param {object} [options]
 * @param {Record<string, object>} [options.states] state id -> state (`{ val, ts, ack }`)
 * @param {Record<string, object>} [options.objects] object id -> object (`getForeignObjectAsync`)
 * @param {Record<string, object>} [options.groups] group id -> group object (`getForeignObjectsAsync('system.group.*')`)
 * @param {Record<string, object[]|Error|(() => Promise<unknown>)>} [options.views] object type -> objects of the
 *   `system` view, an error the view fails with, or a function that answers in its place
 */
export function fakeAdapter({ states = {}, objects = {}, groups = {}, views = {} } = {}) {
  const calls = [];
  return {
    calls,
    /** Thrown by setForeignStateAsync when set (js-controller rejects with `permissionError` without rights). */
    setError: null,
    async subscribeForeignStatesAsync(ids) {
      calls.push(['subscribe', ids]);
    },
    async unsubscribeForeignStatesAsync(ids) {
      calls.push(['unsubscribe', ids]);
    },
    async getForeignStatesAsync(ids) {
      calls.push(['getStates', ids]);
      return Object.fromEntries(ids.filter((id) => id in states).map((id) => [id, states[id]]));
    },
    async getForeignStateAsync(id) {
      return states[id] ?? null;
    },
    async getForeignObjectAsync(id) {
      return objects[id] ?? null;
    },
    async getForeignObjectsAsync(pattern, type) {
      calls.push(['getObjects', pattern, type]);
      return groups;
    },
    async getObjectViewAsync(design, type, range) {
      calls.push(['view', design, type, range]);
      const view = views[type] ?? [];
      if (view instanceof Error) {
        throw view;
      }
      if (typeof view === 'function') {
        return view();
      }
      return { rows: view.map((object) => ({ id: object._id, value: object })) };
    },
    async setForeignStateAsync(id, state, options) {
      calls.push(['set', id, state, options]);
      if (this.setError) {
        throw this.setError;
      }
    },
  };
}

/** Lets every pending promise of the fake adapter settle. */
export const settle = () => new Promise((resolve) => setImmediate(resolve));
