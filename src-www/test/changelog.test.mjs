import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { changelogOf, releasesOf } from '../src/lib/changelog.ts';

const README = [
  '# HomeApp',
  '',
  '## Changelog',
  '',
  '<!--',
  '\tPlaceholder for the next version (at the beginning of the line):',
  '\t### **WORK IN PROGRESS**',
  '-->',
  '',
  '### **WORK IN PROGRESS**',
  '',
  '- not released yet',
  '',
  '### 1.1.0 (2026-12-10)',
  '',
  '#### Fixed',
  '- **Fix**',
  '',
  '### 1.0.0',
  '',
  '* First',
  '',
  '## License',
  '',
  'MIT',
].join('\n');

test('the app reads the releases from the README changelog and skips unreleased changes', () => {
  const list = releasesOf(changelogOf(README));
  assert.deepEqual(
    list.map((r) => [r.version, r.date]),
    [
      ['1.1.0', '2026-12-10'],
      ['1.0.0', ''],
    ],
  );
  assert.equal(list[0].body, '#### Fixed\n- **Fix**');
  assert.equal(list[1].body, '* First', 'the license section is not part of the last release');
});

test('the project README has a changelog whose newest release is the package version', () => {
  const readme = readFileSync(new URL('../../README.md', import.meta.url), 'utf8');
  const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
  assert.equal(releasesOf(changelogOf(readme))[0]?.version, pkg.version);
});
