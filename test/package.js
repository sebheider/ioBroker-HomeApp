// Checks package.json and io-package.json against the rules of the ioBroker repository (name, version,
// required fields, news …) with the shared tests of @iobroker/testing. Run with `npm run test:package`.
const path = require('node:path');
const { tests } = require('@iobroker/testing');

tests.packageFiles(path.join(__dirname, '..'));
