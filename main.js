'use strict';

/**
 * Adapter main file (package.json `main`).
 *
 * HomeApp runs as a web extension inside ioBroker.web (see lib/web.js, io-package.json `webExtension`):
 * js-controller starts no process for adapters in "extension" mode, everything happens in web's
 * process. The adapter below only starts when this file is run directly – which the integration tests
 * of `@iobroker/testing` do to check that the package installs into js-controller and its instance
 * starts. It does nothing but report where HomeApp is served. For development outside of ioBroker see
 * scripts/dev-server.mjs.
 */
const utils = require('@iobroker/adapter-core');

/**
 * Creates the (idle) adapter instance.
 *
 * @param {Partial<utils.AdapterOptions>} [options] options of js-controller in compact mode
 * @returns {ioBroker.Adapter} the adapter instance
 */
function startAdapter(options = {}) {
  const adapter = new utils.Adapter({
    ...options,
    name: 'homeapp',
    // js-controller calls the callback without the adapter as `this`
    ready: () => {
      const web = adapter.config.webInstance || 'web.0';
      adapter.log.info(`HomeApp runs inside the web adapter (${web}) at /homeapp/; this process has nothing to do.`);
    },
  });
  return adapter;
}

if (require.main !== module) {
  module.exports = startAdapter;
} else {
  startAdapter();
}
