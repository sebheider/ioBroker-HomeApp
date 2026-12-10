// Installs the adapter into a temporary js-controller and starts its instance (@iobroker/testing).
// Run with `npm run test:integration`; the CI runs it in the adapter-tests job of test-and-release.yml.
const path = require('node:path');
const { tests } = require('@iobroker/testing');

tests.integration(path.join(__dirname, '..'));
