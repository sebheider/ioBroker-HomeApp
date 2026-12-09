'use strict';

/**
 * Adapter main file (package.json `main`).
 *
 * HomeApp runs as a web extension inside ioBroker.web (see lib/web.js, io-package.json `webExtension`)
 * and has no adapter process of its own, so there is nothing to start here. For development outside of
 * ioBroker see scripts/dev-server.mjs.
 */
module.exports = {};
