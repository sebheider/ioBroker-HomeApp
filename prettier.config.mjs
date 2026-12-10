// Prettier settings: the ioBroker defaults of @iobroker/eslint-config, adjusted to the established layout of this
// project (140 columns, 2 spaces, parentheses around every arrow function parameter, JSX attributes on one line).
import iobrokerPrettierConfig from '@iobroker/eslint-config/prettier.config.mjs';

export default {
  ...iobrokerPrettierConfig,
  printWidth: 140,
  tabWidth: 2,
  arrowParens: 'always',
  singleAttributePerLine: false,
};
