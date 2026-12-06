#!/usr/bin/env node
/**
 * Release and versioning tool of the adapter.
 *
 *   npm run release -- <patch|minor|major|x.y.z> [--dry-run] [--no-git]
 *       Releases the "## [Unreleased]" section of CHANGELOG.md as the new version: sets the version
 *       in all package files and io-package.json (incl. news), then commits and tags "v<version>".
 *       Pushing the tag starts .github/workflows/release.yml (npm, GitHub release, repository file).
 *   node scripts/release.mjs check [--tag v1.2.3]
 *       Fails if the version files, CHANGELOG.md, the io-package.json news or the tag disagree.
 *   node scripts/release.mjs notes <version>
 *       Prints the CHANGELOG.md section of a version (the GitHub release notes).
 *   node scripts/release.mjs repository <out-dir> --repo <owner/name> --ref <tag>
 *       Writes the ioBroker repository file homeapp-repository.json and its hash file.
 */
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  VERSION_FILES,
  buildRepository,
  bumpVersion,
  changelogSection,
  checkVersions,
  newsText,
  releaseChangelog,
  updateIoPackage,
  updatePackageVersion,
} from './lib/release.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const REPOSITORY_FILE = 'homeapp-repository.json';

const readText = (file) => readFileSync(join(ROOT, file), 'utf8');
const readJson = (file) => JSON.parse(readText(file));
const writeJson = (file, json) => writeFileSync(join(ROOT, file), `${JSON.stringify(json, null, 2)}\n`);
const git = (...args) => execFileSync('git', args, { cwd: ROOT, encoding: 'utf8' }).trim();

function option(args, name) {
  const i = args.indexOf(name);
  return i >= 0 ? args[i + 1] : undefined;
}

function readVersionFiles() {
  return Object.fromEntries(VERSION_FILES.filter((f) => existsSync(join(ROOT, f))).map((f) => [f, readJson(f)]));
}

function today() {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

function bump(args) {
  const kind = args.find((a) => !a.startsWith('--'));
  const dryRun = args.includes('--dry-run');
  const useGit = !args.includes('--no-git') && !dryRun;
  if (!kind) throw new Error('Aufruf: npm run release -- <patch|minor|major|x.y.z> [--dry-run] [--no-git]');

  const files = readVersionFiles();
  const problems = checkVersions(files, readText('CHANGELOG.md'));
  if (problems.length) throw new Error(`Versionen sind nicht konsistent:\n  ${problems.join('\n  ')}`);

  const current = files['package.json'].version;
  const version = bumpVersion(current, kind);
  const tag = `v${version}`;
  if (useGit) {
    if (git('status', '--porcelain')) throw new Error('Arbeitsverzeichnis ist nicht sauber – erst committen oder stashen');
    if (git('tag', '--list', tag)) throw new Error(`Tag ${tag} existiert bereits`);
  }

  const { text: changelog, notes } = releaseChangelog(readText('CHANGELOG.md'), version, today());
  const news = newsText(notes);
  console.log(`Version ${current} → ${version}\n\nNews (io-package.json):\n${news}\n`);
  if (dryRun) {
    console.log('--dry-run: keine Dateien geändert');
    return;
  }

  for (const [file, json] of Object.entries(files)) {
    writeJson(file, file === 'io-package.json' ? updateIoPackage(json, version, news) : updatePackageVersion(json, version));
  }
  writeFileSync(join(ROOT, 'CHANGELOG.md'), changelog);
  const changed = [...Object.keys(files), 'CHANGELOG.md'];
  if (!useGit) {
    console.log(`Geändert: ${changed.join(', ')}`);
    return;
  }
  git('add', ...changed);
  git('commit', '-q', '-m', `Release ${tag}`);
  git('tag', '-a', tag, '-m', `HomeApp ${version}`);
  const branch = git('rev-parse', '--abbrev-ref', 'HEAD');
  console.log(`Commit und Tag ${tag} angelegt. Veröffentlichen mit:\n  git push origin ${branch} ${tag}`);
}

function check(args) {
  const problems = checkVersions(readVersionFiles(), readText('CHANGELOG.md'), option(args, '--tag'));
  if (problems.length) throw new Error(`Versionen sind nicht konsistent:\n  ${problems.join('\n  ')}`);
  console.log(`Version ${readJson('package.json').version} ist konsistent`);
}

function notes(args) {
  const version = String(args[0] ?? '').replace(/^v/, '');
  const text = changelogSection(readText('CHANGELOG.md'), version);
  if (!text) throw new Error(`CHANGELOG.md enthält keinen Abschnitt für Version ${version}`);
  console.log(text);
}

function repository(args) {
  const outDir = args[0];
  const repo = option(args, '--repo');
  const ref = option(args, '--ref');
  if (!outDir || !repo || !ref) throw new Error('Aufruf: release.mjs repository <out-dir> --repo <owner/name> --ref <tag>');
  const { json, hash } = buildRepository(readJson('io-package.json'), {
    rawBase: `https://raw.githubusercontent.com/${repo}/${ref}`,
    published: new Date().toISOString(),
  });
  mkdirSync(outDir, { recursive: true });
  writeFileSync(join(outDir, REPOSITORY_FILE), json);
  writeFileSync(join(outDir, REPOSITORY_FILE.replace(/\.json$/, '-hash.json')), hash);
  console.log(`${REPOSITORY_FILE} geschrieben nach ${outDir}`);
}

const commands = { bump, check, notes, repository };
const [command, ...args] = process.argv.slice(2);
try {
  if (!commands[command]) throw new Error(`Unbekannter Befehl "${command ?? ''}" – erlaubt: ${Object.keys(commands).join(', ')}`);
  commands[command](args);
} catch (e) {
  console.error(e.message);
  process.exit(1);
}
