'use strict';

/**
 * Adapter main file (package.json `main`).
 *
 * HomeApp runs as a web extension inside ioBroker.web (see lib/web.js, io-package.json `webExtension`)
 * and has no adapter process of its own, so there is nothing to start here. The standalone server lives in
 * server/src/index.js.
 */
module.exports = {};
