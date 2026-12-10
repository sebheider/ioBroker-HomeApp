import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { cpSync, mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { createHash } from 'node:crypto';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import {
  MAX_NEWS,
  buildRepository,
  bumpVersion,
  checkVersions,
  compareVersions,
  newsText,
  changelogSection,
  latestChangelogVersion,
  releaseChangelog,
  updateIoPackage,
} from '../lib/release.mjs';

/** README.md with the changelog in the format of the ioBroker repository (placeholder comment included). */
const CHANGELOG = [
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
  '#### Fixed',
  '- **Fix**: a [link](https://x.y) and `code`.',
  '- Second',
  '  wrapped line',
  '  - nested detail',
  '',
  '### 1.0.0 (2026-12-03)',
  '',
  '- First',
  '',
  '## License',
  '',
  'MIT',
  '',
].join('\n');

test('bumps like semver and rejects versions that are not higher', () => {
  assert.equal(bumpVersion('1.2.3', 'patch'), '1.2.4');
  assert.equal(bumpVersion('1.2.3', 'minor'), '1.3.0');
  assert.equal(bumpVersion('1.2.3', 'major'), '2.0.0');
  assert.equal(bumpVersion('1.3.0-beta.2', 'minor'), '1.3.0');
  assert.equal(bumpVersion('1.2.3', 'v1.3.0-beta.1'), '1.3.0-beta.1');
  assert.throws(() => bumpVersion('1.2.3', '1.2.3'), /must be higher/);
  assert.throws(() => bumpVersion('1.2.3', '1.2'), /Invalid version/);
  assert.ok(compareVersions('1.3.0-beta.10', '1.3.0-beta.2') > 0);
  assert.ok(compareVersions('1.3.0', '1.3.0-rc.1') > 0);
});

test('releases the WORK IN PROGRESS entry of the README changelog and keeps the placeholder', () => {
  const { text, notes } = releaseChangelog(CHANGELOG, '1.1.0', '2026-12-04');
  assert.match(text, /^### 1\.1\.0 \(2026-12-04\)\n\n#### Fixed\n- \*\*Fix\*\*/m);
  assert.doesNotMatch(text, /^### \*\*WORK IN PROGRESS\*\*$/m);
  assert.match(text, /^\t### \*\*WORK IN PROGRESS\*\*$/m, 'the placeholder comment stays');
  assert.ok(notes.startsWith('#### Fixed') && notes.endsWith('- nested detail'));
  assert.equal(latestChangelogVersion(text), '1.1.0');
  // the indented placeholder inside the comment is no entry
  assert.throws(() => releaseChangelog(text, '1.2.0', '2026-12-05'), /no "### \*\*WORK IN PROGRESS\*\*" entry/);
  assert.throws(() => releaseChangelog('## Changelog\n\n### **WORK IN PROGRESS**\n\n### 1.0.0\n', '1.1.0', 'd'), /is empty/);
  assert.throws(() => releaseChangelog(CHANGELOG, '1.0.0', 'd'), /already contains/);
});

test('an entry ends at the next entry or at the end of the changelog section', () => {
  assert.equal(changelogSection(CHANGELOG, '1.0.0'), '- First', 'the "## License" section is not part of it');
  assert.equal(latestChangelogVersion(CHANGELOG), '1.0.0', 'the unreleased entry has no version');
  // CHANGELOG_OLD.md has no "## Changelog" heading: the whole file is the changelog
  assert.equal(changelogSection('# Older changes\n\n### 0.9.0 (2026-12-06)\n\n- Old\n', '0.9.0'), '- Old');
  assert.equal(changelogSection(CHANGELOG, '2.0.0'), '');
});

test('news are plain text, one line per top-level bullet, and limited in length', () => {
  const { notes } = releaseChangelog(CHANGELOG, '1.1.0', 'd');
  assert.equal(newsText(notes), 'Fix: a link and code.\nSecond wrapped line');
  const long = newsText(`- ${'x'.repeat(50)}`, 20);
  assert.equal(long.length, 20);
  assert.ok(long.endsWith('…'));
});

test('io-package.json gets the version and the newest news first, older ones trimmed', () => {
  const news = Object.fromEntries(Array.from({ length: MAX_NEWS }, (_, i) => [`1.0.${MAX_NEWS - 1 - i}`, { en: `n${i}` }]));
  const next = updateIoPackage({ common: { name: 'a', version: `1.0.${MAX_NEWS - 1}`, news }, native: {} }, '1.1.0', 'new');
  assert.equal(next.common.version, '1.1.0');
  assert.deepEqual(Object.keys(next.common.news)[0], '1.1.0');
  assert.equal(Object.keys(next.common.news).length, MAX_NEWS);
  assert.equal(next.common.news['1.0.0'], undefined);
  assert.deepEqual(next.native, {});
});

test('version check finds mismatching files, lock entries, news, changelog and tag', () => {
  const files = {
    'package.json': { version: '1.1.0' },
    'package-lock.json': { version: '1.1.0', packages: { '': { version: '1.0.0' } } },
    'src-www/package.json': { version: '1.0.0' },
    'io-package.json': { common: { version: '1.1.0', news: { '1.0.0': { en: 'x' } } } },
  };
  const problems = checkVersions(files, CHANGELOG, 'v1.2.0');
  assert.equal(problems.length, 5);
  assert.match(problems.join('\n'), /package-lock\.json: packages/);
  assert.match(problems.join('\n'), /src-www\/package\.json/);
  assert.match(problems.join('\n'), /no news for 1\.1\.0/);
  assert.match(problems.join('\n'), /README\.md changelog: newest version is 1\.0\.0/);
  assert.match(problems.join('\n'), /Tag v1\.2\.0/);
});

test('repository file lists the adapter for an npm install, pinned to the release tag', () => {
  const ioPackage = {
    common: { name: 'homeapp', version: '1.1.0', title: 'T', icon: 'i.png', news: {}, dependencies: [{ 'js-controller': '>=6.0.11' }] },
  };
  const { json, hash } = buildRepository(ioPackage, { rawBase: 'https://raw/x/v1.1.0', published: '2026-12-04T00:00:00.000Z' });
  const repo = JSON.parse(json);
  const entry = repo['homeapp'];
  assert.equal(entry.version, '1.1.0');
  assert.equal(entry.meta, 'https://raw/x/v1.1.0/io-package.json');
  assert.equal(entry.icon, 'https://raw/x/v1.1.0/admin/i.png');
  assert.deepEqual(entry.blockedVersions, []);
  assert.deepEqual(entry.dependencies, [{ 'js-controller': '>=6.0.11' }]);
  // js-controller 6/7 do not install from npm when an entry has a non-tarball "url"
  assert.equal('url' in entry, false);
  assert.equal(Object.keys(repo._repoInfo.name).length, 11);
  assert.equal(JSON.parse(hash).hash, createHash('sha256').update(json).digest('hex'));
});

test('release CLI updates all version files and the README changelog consistently', () => {
  const src = join(dirname(fileURLToPath(import.meta.url)), '..');
  const dir = mkdtempSync(join(tmpdir(), 'homeapp-release-'));
  try {
    cpSync(src, join(dir, 'scripts'), { recursive: true });
    mkdirSync(join(dir, 'src-www'));
    mkdirSync(join(dir, 'server'));
    const lock = { name: 'x', version: '1.0.0', lockfileVersion: 3, packages: { '': { name: 'x', version: '1.0.0' } } };
    for (const p of ['', 'src-www/', 'server/']) {
      writeFileSync(join(dir, `${p}package.json`), `${JSON.stringify({ name: 'x', version: '1.0.0' }, null, 2)}\n`);
      // the server package has no dependencies of its own and therefore no lock file
      if (p !== 'server/') {
        writeFileSync(join(dir, `${p}package-lock.json`), `${JSON.stringify(lock, null, 2)}\n`);
      }
    }
    writeFileSync(
      join(dir, 'io-package.json'),
      JSON.stringify({ common: { name: 'homeapp', version: '1.0.0', news: { '1.0.0': { en: 'First' } } } }),
    );
    writeFileSync(join(dir, 'README.md'), CHANGELOG);

    execFileSync(process.execPath, [join(dir, 'scripts/release.mjs'), 'bump', 'patch', '--no-git'], { encoding: 'utf8' });
    execFileSync(process.execPath, [join(dir, 'scripts/release.mjs'), 'check', '--tag', 'v1.0.1'], { encoding: 'utf8' });
    const lockAfter = JSON.parse(readFileSync(join(dir, 'src-www/package-lock.json'), 'utf8'));
    assert.equal(lockAfter.packages[''].version, '1.0.1');
    assert.equal(JSON.parse(readFileSync(join(dir, 'server/package.json'), 'utf8')).version, '1.0.1');
    assert.match(readFileSync(join(dir, 'README.md'), 'utf8'), /^### 1\.0\.1 \(\d{4}-\d{2}-\d{2}\)$/m);
    const notes = execFileSync(process.execPath, [join(dir, 'scripts/release.mjs'), 'notes', 'v1.0.1'], { encoding: 'utf8' });
    assert.match(notes, /^#### Fixed/);
    const news = JSON.parse(readFileSync(join(dir, 'io-package.json'), 'utf8')).common.news;
    assert.deepEqual(Object.keys(news), ['1.0.1', '1.0.0']);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
