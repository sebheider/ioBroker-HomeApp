#!/usr/bin/env node
/**
 * Release and versioning tool of the adapter.
 *
 *   npm run release -- <patch|minor|major|x.y.z> [--dry-run] [--no-git]
 *       (= node scripts/release.mjs bump …) Releases the "## [Unreleased]" section of CHANGELOG.md
 *       as the new version: sets the version in all package files and io-package.json (incl. news),
 *       then commits and tags "v<version>". Pushing the tag starts .github/workflows/release.yml
 *       (npm, GitHub release, repository file). --dry-run only prints the new version and news,
 *       --no-git writes the files without committing and tagging.
 *   node scripts/release.mjs check [--tag v1.2.3]
 *       Fails if the version files, CHANGELOG.md, the io-package.json news or the tag disagree.
 *   node scripts/release.mjs notes <version>
 *       Prints the CHANGELOG.md section of a version (the GitHub release notes).
 *   node scripts/release.mjs repository <out-dir> --repo <owner/name> --ref <tag>
 *       Writes the ioBroker repository file homeapp-repository.json and its hash file.
 *
 * Errors are printed to stderr and end the process with exit code 1. The file format logic lives in
 * scripts/lib/release.mjs; this file only does the I/O.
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

/** Project root (the parent of scripts/). */
const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const CHANGELOG = 'CHANGELOG.md';
const REPOSITORY_FILE = 'homeapp-repository.json';
const REPOSITORY_HASH_FILE = 'homeapp-repository-hash.json';

/** Usage lines of the commands that take arguments. */
const USAGE = {
  bump: 'Usage: npm run release -- <patch|minor|major|x.y.z> [--dry-run] [--no-git]',
  notes: 'Usage: release.mjs notes <version>',
  repository: 'Usage: release.mjs repository <out-dir> --repo <owner/name> --ref <tag>',
};

/**
 * Reads a text file relative to the project root.
 *
 * @param {string} file
 * @returns {string}
 */
const readText = (file) => readFileSync(join(ROOT, file), 'utf8');

/**
 * Reads a JSON file relative to the project root.
 *
 * @param {string} file
 * @returns {any}
 */
const readJson = (file) => JSON.parse(readText(file));

/**
 * Writes a JSON file relative to the project root (2-space indentation, final newline as npm does).
 *
 * @param {string} file
 * @param {unknown} json
 */
const writeJson = (file, json) => writeFileSync(join(ROOT, file), `${JSON.stringify(json, null, 2)}\n`);

/**
 * Runs git in the project root.
 *
 * @param {...string} args
 * @returns {string} trimmed standard output
 */
const git = (...args) => execFileSync('git', args, { cwd: ROOT, encoding: 'utf8' }).trim();

/**
 * Value of a command line option like `--tag v1.2.3`.
 *
 * @param {string[]} args
 * @param {string} name option name including the dashes
 * @returns {string | undefined}
 */
function option(args, name) {
  const i = args.indexOf(name);
  return i >= 0 ? args[i + 1] : undefined;
}

/**
 * The existing VERSION_FILES with their parsed content (server/ has no lock file, for example).
 *
 * @returns {Record<string, any>}
 */
function readVersionFiles() {
  return Object.fromEntries(VERSION_FILES.filter((f) => existsSync(join(ROOT, f))).map((f) => [f, readJson(f)]));
}

/**
 * Today's local date as YYYY-MM-DD (the release date in CHANGELOG.md).
 *
 * @returns {string}
 */
function today() {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

/**
 * Throws one error listing all problems found by checkVersions.
 *
 * @param {string[]} problems
 */
function assertConsistent(problems) {
  if (problems.length) throw new Error(`Versions are not consistent:\n  ${problems.join('\n  ')}`);
}

/**
 * Refuses to release from a dirty working tree or with an existing tag.
 *
 * @param {string} tag
 */
function assertGitReady(tag) {
  if (git('status', '--porcelain')) throw new Error('The working tree is not clean – commit or stash first');
  if (git('tag', '--list', tag)) throw new Error(`Tag ${tag} already exists`);
}

/**
 * Writes the new version into all version files and the released CHANGELOG.md.
 *
 * @param {Record<string, any>} files version files and their current content
 * @param {string} version
 * @param {string} news io-package.json news of the version
 * @param {string} changelog new CHANGELOG.md text
 * @returns {string[]} the changed files
 */
function writeRelease(files, version, news, changelog) {
  for (const [file, json] of Object.entries(files)) {
    writeJson(file, file === 'io-package.json' ? updateIoPackage(json, version, news) : updatePackageVersion(json, version));
  }
  writeFileSync(join(ROOT, CHANGELOG), changelog);
  return [...Object.keys(files), CHANGELOG];
}

/**
 * Commits the changed files as "Release v…" and creates the annotated tag.
 *
 * @param {string[]} changed
 * @param {string} version
 */
function commitAndTag(changed, version) {
  const tag = `v${version}`;
  git('add', ...changed);
  git('commit', '-q', '-m', `Release ${tag}`);
  git('tag', '-a', tag, '-m', `HomeApp ${version}`);
  const branch = git('rev-parse', '--abbrev-ref', 'HEAD');
  console.log(`Created commit and tag ${tag}. Publish with:\n  git push origin ${branch} ${tag}`);
}

/**
 * `bump <patch|minor|major|x.y.z> [--dry-run] [--no-git]`: releases the [Unreleased] changes.
 *
 * @param {string[]} args
 */
function bump(args) {
  const kind = args.find((a) => !a.startsWith('--'));
  const dryRun = args.includes('--dry-run');
  const useGit = !dryRun && !args.includes('--no-git');
  if (!kind) throw new Error(USAGE.bump);

  const files = readVersionFiles();
  const changelogText = readText(CHANGELOG);
  assertConsistent(checkVersions(files, changelogText));

  const current = files['package.json'].version;
  const version = bumpVersion(current, kind);
  if (useGit) assertGitReady(`v${version}`);

  const { text: changelog, notes } = releaseChangelog(changelogText, version, today());
  const news = newsText(notes);
  console.log(`Version ${current} → ${version}\n\nNews (io-package.json):\n${news}\n`);
  if (dryRun) {
    console.log('--dry-run: no files changed');
    return;
  }

  const changed = writeRelease(files, version, news, changelog);
  if (useGit) commitAndTag(changed, version);
  else console.log(`Changed: ${changed.join(', ')}`);
}

/**
 * `check [--tag v1.2.3]`: fails if the versions are not consistent.
 *
 * @param {string[]} args
 */
function check(args) {
  assertConsistent(checkVersions(readVersionFiles(), readText(CHANGELOG), option(args, '--tag')));
  console.log(`Version ${readJson('package.json').version} is consistent`);
}

/**
 * `notes <version>`: prints the CHANGELOG.md section of the version ("v" prefix allowed).
 *
 * @param {string[]} args
 */
function notes(args) {
  const version = String(args[0] ?? '').replace(/^v/, '');
  if (!version) throw new Error(USAGE.notes);
  const text = changelogSection(readText(CHANGELOG), version);
  if (!text) throw new Error(`CHANGELOG.md has no section for version ${version}`);
  console.log(text);
}

/**
 * `repository <out-dir> --repo <owner/name> --ref <tag>`: writes the ioBroker repository file and
 * its hash file into `out-dir`, with the raw file URLs pinned to the release tag.
 *
 * @param {string[]} args
 */
function repository(args) {
  const outDir = args[0];
  const repo = option(args, '--repo');
  const ref = option(args, '--ref');
  if (!outDir || !repo || !ref) throw new Error(USAGE.repository);
  const { json, hash } = buildRepository(readJson('io-package.json'), {
    rawBase: `https://raw.githubusercontent.com/${repo}/${ref}`,
    published: new Date().toISOString(),
  });
  mkdirSync(outDir, { recursive: true });
  writeFileSync(join(outDir, REPOSITORY_FILE), json);
  writeFileSync(join(outDir, REPOSITORY_HASH_FILE), hash);
  console.log(`${REPOSITORY_FILE} written to ${outDir}`);
}

/** @type {Record<string, (args: string[]) => void>} */
const COMMANDS = { bump, check, notes, repository };

const [command, ...args] = process.argv.slice(2);
try {
  if (!Object.hasOwn(COMMANDS, command ?? '')) {
    throw new Error(`Unknown command "${command ?? ''}" – allowed: ${Object.keys(COMMANDS).join(', ')}`);
  }
  COMMANDS[command](args);
} catch (e) {
  console.error(e.message);
  process.exit(1);
}
