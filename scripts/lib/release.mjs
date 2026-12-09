/**
 * Versioning helpers for the adapter release: version parsing and bumps, the CHANGELOG.md release
 * section, the io-package.json news, the version consistency check and the ioBroker repository file
 * that lets Admin offer updates.
 *
 * CHANGELOG.md is the source of the release notes: the app shows it as "What's new", the GitHub
 * release takes its section and the io-package.json news are derived from it.
 *
 * All functions are pure (no file system or git access); the command line tool scripts/release.mjs
 * reads and writes the files.
 */
import { createHash } from 'node:crypto';

/**
 * @typedef {object} ParsedVersion
 * @property {number} major
 * @property {number} minor
 * @property {number} patch
 * @property {string[]} pre prerelease identifiers, e.g. ['beta', '1'] for "1.2.0-beta.1"; empty for a release
 */

/** @typedef {Record<string, any>} Json parsed content of a JSON file */

/** Files carrying the version, relative to the project root. Lock files keep it in two places. */
export const VERSION_FILES = [
  'package.json',
  'package-lock.json',
  'client/package.json',
  'client/package-lock.json',
  'server/package.json',
  'io-package.json',
];

/** Languages ioBroker uses for translated texts. */
export const LANGUAGES = ['en', 'de', 'ru', 'pt', 'nl', 'fr', 'it', 'es', 'pl', 'uk', 'zh-cn'];

/** ioBroker recommends to keep at most this many news entries in io-package.json. */
export const MAX_NEWS = 7;

const VERSION_RE = /^(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?$/;
const UNRELEASED_RE = /^## \[unreleased\]/i;
const LATEST_VERSION_RE = /^## \[(\d+\.\d+\.\d+[^\]]*)\]/m;

/**
 * Splits a version like "1.2.3-beta.1" into its numeric core and the prerelease identifiers.
 *
 * @param {string} version
 * @returns {ParsedVersion}
 * @throws {Error} if `version` is not "x.y.z" or "x.y.z-pre"
 */
export function parseVersion(version) {
  const m = VERSION_RE.exec(String(version).trim());
  if (!m) throw new Error(`Invalid version "${version}" (expected x.y.z or x.y.z-pre)`);
  return { major: +m[1], minor: +m[2], patch: +m[3], pre: m[4] ? m[4].split('.') : [] };
}

/**
 * Semver precedence of two prerelease identifiers: numeric ones compare numerically and rank below
 * alphanumeric ones, which compare in ASCII order.
 *
 * @param {string} a
 * @param {string} b
 * @returns {number} negative if a < b, 0 if equal, positive if a > b
 */
function compareIdentifiers(a, b) {
  const aNumeric = /^\d+$/.test(a);
  const bNumeric = /^\d+$/.test(b);
  if (aNumeric && bNumeric && +a !== +b) return +a - +b;
  if (aNumeric !== bNumeric) return aNumeric ? -1 : 1;
  if (a !== b) return a < b ? -1 : 1;
  return 0;
}

/**
 * Semver precedence of two prerelease parts: a release (no identifiers) ranks above its
 * prereleases, otherwise the identifiers are compared one by one and a shorter list ranks lower.
 *
 * @param {string[]} a
 * @param {string[]} b
 * @returns {number} negative if a < b, 0 if equal, positive if a > b
 */
function comparePrereleases(a, b) {
  if (!a.length || !b.length) return b.length - a.length;
  for (let i = 0; i < Math.max(a.length, b.length); i++) {
    if (a[i] === undefined) return -1;
    if (b[i] === undefined) return 1;
    const order = compareIdentifiers(a[i], b[i]);
    if (order) return order;
  }
  return 0;
}

/**
 * Semver precedence of two versions.
 *
 * @param {string} a
 * @param {string} b
 * @returns {number} negative if a < b, 0 if equal, positive if a > b
 */
export function compareVersions(a, b) {
  const x = parseVersion(a);
  const y = parseVersion(b);
  for (const part of ['major', 'minor', 'patch']) {
    if (x[part] !== y[part]) return x[part] - y[part];
  }
  return comparePrereleases(x.pre, y.pre);
}

/**
 * True for versions with a prerelease part like "1.2.0-beta.1".
 *
 * @param {string} version
 * @returns {boolean}
 */
export function isPrerelease(version) {
  return parseVersion(version).pre.length > 0;
}

/**
 * Next version per bump kind, as npm/semver computes it: a prerelease is first completed to its
 * release (so "1.1.0-beta.2" + minor = "1.1.0") before the version number is increased.
 *
 * @type {Record<'major' | 'minor' | 'patch', (v: ParsedVersion) => string>}
 */
const BUMPS = {
  major: (v) => (v.pre.length && !v.minor && !v.patch ? `${v.major}.0.0` : `${v.major + 1}.0.0`),
  minor: (v) => (v.pre.length && !v.patch ? `${v.major}.${v.minor}.0` : `${v.major}.${v.minor + 1}.0`),
  patch: (v) => (v.pre.length ? `${v.major}.${v.minor}.${v.patch}` : `${v.major}.${v.minor}.${v.patch + 1}`),
};

/**
 * Next version for "patch", "minor" or "major" (see BUMPS) or an explicit version (a leading "v" is
 * allowed), which must be higher than the current one.
 *
 * @param {string} current current version
 * @param {string} kind "patch", "minor", "major" or an explicit version like "1.3.0-beta.1"
 * @returns {string} the new version
 * @throws {Error} if the explicit version is invalid or the new version is not higher than `current`
 */
export function bumpVersion(current, kind) {
  const v = parseVersion(current);
  let next;
  if (Object.hasOwn(BUMPS, kind)) {
    next = BUMPS[kind](v);
  } else {
    next = String(kind ?? '').replace(/^v/, '');
    parseVersion(next);
  }
  if (compareVersions(next, current) <= 0) {
    throw new Error(`New version ${next} must be higher than the current version ${current}`);
  }
  return next;
}

/**
 * Line index range of the first "## …" section whose heading matches `test`.
 *
 * @param {string[]} lines lines of CHANGELOG.md
 * @param {(line: string) => boolean} test
 * @returns {{start: number, end: number} | null} heading line and the (exclusive) end of the section
 */
function findSection(lines, test) {
  const start = lines.findIndex((line) => line.startsWith('## ') && test(line));
  if (start < 0) return null;
  let end = start + 1;
  while (end < lines.length && !lines[end].startsWith('## ')) end++;
  return { start, end };
}

/**
 * Heading test for the section of `version`.
 *
 * @param {string} version
 * @returns {(line: string) => boolean}
 */
const isVersionHeading = (version) => (line) => line.startsWith(`## [${version}]`);

/**
 * Trimmed body of a section.
 *
 * @param {string[]} lines
 * @param {{start: number, end: number}} section
 * @returns {string}
 */
const sectionBody = (lines, section) =>
  lines
    .slice(section.start + 1, section.end)
    .join('\n')
    .trim();

/**
 * Release notes (Markdown body) of the given version.
 *
 * @param {string} text content of CHANGELOG.md
 * @param {string} version version without "v"
 * @returns {string} the notes, '' if CHANGELOG.md has no such section
 */
export function changelogSection(text, version) {
  const lines = text.split('\n');
  const section = findSection(lines, isVersionHeading(version));
  return section ? sectionBody(lines, section) : '';
}

/**
 * Version of the newest "## [x.y.z]" heading, as the app reads it (client/src/lib/version.ts).
 *
 * @param {string} text content of CHANGELOG.md
 * @returns {string | null}
 */
export function latestChangelogVersion(text) {
  return LATEST_VERSION_RE.exec(text)?.[1] ?? null;
}

/**
 * Turns the "## [Unreleased]" section into "## [version] – date". No new empty [Unreleased]
 * section is added, because the app would show it as an empty release.
 *
 * @param {string} text content of CHANGELOG.md
 * @param {string} version the new version
 * @param {string} date release date (YYYY-MM-DD)
 * @returns {{text: string, notes: string}} the new changelog text and the release notes of the version
 * @throws {Error} if the version already has a section or there is no (or an empty) [Unreleased] section
 */
export function releaseChangelog(text, version, date) {
  const lines = text.split('\n');
  if (findSection(lines, isVersionHeading(version))) {
    throw new Error(`CHANGELOG.md already contains a section for ${version}`);
  }
  const section = findSection(lines, (line) => UNRELEASED_RE.test(line));
  if (!section) {
    throw new Error('CHANGELOG.md has no "## [Unreleased]" section with the changes of this version');
  }
  const notes = sectionBody(lines, section);
  if (!notes) throw new Error('The "## [Unreleased]" section in CHANGELOG.md is empty');
  lines[section.start] = `## [${version}] – ${date}`;
  return { text: lines.join('\n'), notes };
}

/**
 * Plain text of a Markdown snippet: links, images, bold and code marks removed, whitespace collapsed.
 *
 * @param {string} markdown
 * @returns {string}
 */
function plainText(markdown) {
  return markdown
    .replace(/!?\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/(\*\*|__)(.+?)\1/g, '$2')
    .replace(/`([^`]*)`/g, '$1')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * News text for io-package.json: one plain-text line per top-level bullet of the release notes
 * (wrapped lines are joined, nested bullets left out), or the whole notes as one line if there are
 * no bullets.
 *
 * @param {string} notes release notes (Markdown)
 * @param {number} [max=1000] maximum length; longer texts are cut and end with "…"
 * @returns {string}
 */
export function newsText(notes, max = 1000) {
  const bullets = [];
  for (const line of notes.split('\n')) {
    const bullet = /^[-*]\s+(.*)$/.exec(line);
    if (bullet) {
      bullets.push(plainText(bullet[1]));
    } else if (/^\s+\S/.test(line) && !/^\s+[-*]\s/.test(line) && bullets.length) {
      bullets[bullets.length - 1] += ` ${plainText(line)}`;
    }
  }
  const text = (bullets.length ? bullets : [plainText(notes)]).filter(Boolean).join('\n');
  return text.length > max ? `${text.slice(0, max - 1).trimEnd()}…` : text;
}

/**
 * Sets the version in io-package.json and puts its news first, keeping at most MAX_NEWS entries.
 * The text is English; Admin falls back to it for languages without a translation.
 *
 * @param {Json} ioPackage parsed io-package.json (not modified)
 * @param {string} version the new version
 * @param {string} text news text of the version (see newsText)
 * @returns {Json} the updated io-package.json content
 */
export function updateIoPackage(ioPackage, version, text) {
  const news = { [version]: { en: text } };
  for (const [v, entry] of Object.entries(ioPackage.common.news ?? {})) {
    if (v !== version && Object.keys(news).length < MAX_NEWS) news[v] = entry;
  }
  return { ...ioPackage, common: { ...ioPackage.common, version, news } };
}

/**
 * Sets `version` in a package.json or package-lock.json object (the lock file also in its root
 * package entry `packages[""]`).
 *
 * @param {Json} pkg parsed file content (not modified)
 * @param {string} version
 * @returns {Json} the updated content
 */
export function updatePackageVersion(pkg, version) {
  const next = { ...pkg, version };
  if (next.packages?.['']) next.packages = { ...next.packages, '': { ...next.packages[''], version } };
  return next;
}

/**
 * Version stored in one of the VERSION_FILES.
 *
 * @param {string} file path relative to the project root
 * @param {Json} json parsed file content
 * @returns {string | undefined}
 */
export function versionOf(file, json) {
  return file === 'io-package.json' ? json.common?.version : json.version;
}

/**
 * Problems with the versioning: all files must carry the same version as package.json, CHANGELOG.md
 * and the io-package.json news must describe it, and a release tag must match it.
 *
 * @param {Record<string, Json>} files VERSION_FILES (those that exist) mapped to their parsed content
 * @param {string} changelog content of CHANGELOG.md
 * @param {string} [tag] git tag like "v1.2.3" to check as well
 * @returns {string[]} one message per problem; empty if everything is consistent
 */
export function checkVersions(files, changelog, tag) {
  const problems = [];
  const version = versionOf('package.json', files['package.json']);
  for (const file of VERSION_FILES) {
    const json = files[file];
    if (!json) continue;
    const found = versionOf(file, json);
    if (found !== version) problems.push(`${file}: version ${found}, expected ${version}`);
    const rootPackage = json.packages?.[''];
    if (rootPackage && rootPackage.version !== version) {
      problems.push(`${file}: packages[""].version ${rootPackage.version}, expected ${version}`);
    }
  }
  const ioPackage = files['io-package.json'];
  if (ioPackage && !ioPackage.common?.news?.[version]?.en) {
    problems.push(`io-package.json: no news for ${version}`);
  }
  const latest = latestChangelogVersion(changelog);
  if (latest !== version) {
    problems.push(`CHANGELOG.md: newest version is ${latest ?? '(none)'}, expected ${version}`);
  }
  if (tag !== undefined && tag !== `v${version}`) {
    problems.push(`Tag ${tag} does not match version ${version} (expected v${version})`);
  }
  return problems;
}

/**
 * ioBroker repository file with this adapter, in the format of the official repositories. Admin
 * shows updates from it, and js-controller installs the listed version from npm.
 *
 * @param {Json} ioPackage parsed io-package.json
 * @param {object} options
 * @param {string} options.rawBase base URL of the raw files of this release, e.g. https://raw.githubusercontent.com/owner/repo/v1.2.3
 * @param {string} options.published ISO date of the release
 * @returns {{json: string, hash: string}} the repository JSON text and the matching hash file text
 */
export function buildRepository(ioPackage, { rawBase, published }) {
  const common = ioPackage.common;
  const icon = `${rawBase}/admin/${common.icon}`;
  // no "url": js-controller 6/7 would then refuse to install the adapter from npm
  const entry = {
    ...common,
    meta: `${rawBase}/io-package.json`,
    icon,
    extIcon: icon,
    blockedVersions: [],
    published,
    versionDate: published,
  };
  const name = Object.fromEntries(LANGUAGES.map((lang) => [lang, `${common.titleLang?.[lang] ?? common.title} (GitHub)`]));
  const repository = { _repoInfo: { name, repoTime: published }, [common.name]: entry };
  const json = `${JSON.stringify(repository, null, 2)}\n`;
  const hash = createHash('sha256').update(json).digest('hex');
  return { json, hash: `${JSON.stringify({ hash }, null, 2)}\n` };
}
