// ESLint (flat config) with the shared rules of ioBroker (@iobroker/eslint-config). Formatting is checked by
// eslint-plugin-prettier against the project's own .prettierrc.json. Linted is the code that runs in ioBroker
// (main.js, lib/, server/) and the tooling (scripts/, test/); the interface in src-www is type-checked and tested
// on its own (npm --prefix src-www test), examples/ holds browser code of sample modules.
import config, { esmConfig } from '@iobroker/eslint-config';

/** ES module parts of the project: the server (its package.json has "type": "module") and the tooling. */
const ESM_FILES = ['server/**/*.js', 'server/**/*.mjs', 'scripts/**/*.mjs', '*.mjs'];

export default [
  {
    ignores: [
      'src-www/',
      'examples/',
      'kiosk-agent/',
      'admin/',
      'docs/',
      'data/',
      'dist-release/',
      'dist-pack/',
      '.dev-server/',
      '**/node_modules/',
    ],
  },
  ...config,
  ...esmConfig.map((entry) => ({ ...entry, files: ESM_FILES })),
  {
    // The shared config applies the TypeScript flavour of eslint-plugin-jsdoc to all files. This project is
    // plain JavaScript typed through JSDoc, where @typedef, @property, @type and @callback carry the types:
    // check them in JavaScript mode, and never let a fixer insert empty @param stubs or empty doc blocks.
    files: ['**/*.js', '**/*.mjs', '**/*.cjs'],
    settings: { jsdoc: { mode: 'typescript' } },
    rules: {
      'jsdoc/check-tag-names': ['warn', { typed: false }],
      'jsdoc/require-param': ['warn', { enableFixer: false }],
      'jsdoc/require-jsdoc': [
        'warn',
        {
          enableFixer: false,
          publicOnly: true,
          require: { ClassDeclaration: true, MethodDefinition: true, FunctionDeclaration: true },
        },
      ],
      // the descriptions are prose next to the tags; a type plus a speaking name is enough for a parameter
      'jsdoc/require-param-description': 'off',
      'jsdoc/require-returns-description': 'off',
      'jsdoc/require-property-description': 'off',
    },
  },
];
