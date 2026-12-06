/**
 * Versioning helpers for the adapter release: version bumps, the CHANGELOG.md release section,
 * the io-package.json news and the ioBroker repository file that lets Admin offer updates.
 *
 * CHANGELOG.md is the source of the release notes: the app shows it as "What's new", the GitHub
 * release takes its section and the io-package.json news are derived from it.
 */
import { createHash } from 'node:crypto';

/** Files carrying the version, relative to the project root. Lock files keep it in two places. */
export const VERSION_FILES = [
  'package.json',
  'package-lock.json',
  'client/package.json',
  'client/package-lock.json',
  'server/package.json',
  'server/package-lock.json',
  'io-package.json',
];

/** Languages ioBroker uses for translated texts. */
export const LANGUAGES = ['en', 'de', 'ru', 'pt', 'nl', 'fr', 'it', 'es', 'pl', 'uk', 'zh-cn'];

/** ioBroker recommends to keep at most this many news entries in io-package.json. */
export const MAX_NEWS = 7;

const VERSION_RE = /^(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?$/;

/** Splits "1.2.3-beta.1" into its numeric core and the prerelease identifiers. */
export function parseVersion(version) {
  const m = VERSION_RE.exec(String(version).trim());
  if (!m) throw new Error(`Ungültige Version "${version}" (erwartet x.y.z oder x.y.z-pre)`);
  return { major: +m[1], minor: +m[2], patch: +m[3], pre: m[4] ? m[4].split('.') : [] };
}

/** Semver precedence: negative if a < b, 0 if equal, positive if a > b. */
export function compareVersions(a, b) {
  const x = parseVersion(a);
  const y = parseVersion(b);
  for (const k of ['major', 'minor', 'patch']) {
    if (x[k] !== y[k]) return x[k] - y[k];
  }
  // a release ranks above its prereleases
  if (!x.pre.length || !y.pre.length) return y.pre.length - x.pre.length;
  for (let i = 0; i < Math.max(x.pre.length, y.pre.length); i++) {
    if (x.pre[i] === undefined) return -1;
    if (y.pre[i] === undefined) return 1;
    const xn = /^\d+$/.test(x.pre[i]);
    const yn = /^\d+$/.test(y.pre[i]);
    if (xn && yn && +x.pre[i] !== +y.pre[i]) return +x.pre[i] - +y.pre[i];
    if (xn !== yn) return xn ? -1 : 1;
    if (x.pre[i] !== y.pre[i]) return x.pre[i] < y.pre[i] ? -1 : 1;
  }
  return 0;
}

/** True for versions with a prerelease part like "1.2.0-beta.1". */
export function isPrerelease(version) {
  return parseVersion(version).pre.length > 0;
}

/**
 * Next version for "patch", "minor" or "major" (as npm/semver does it, so "1.1.0-beta.2" + minor
 * is "1.1.0") or an explicit version, which must be higher than the current one.
 */
export function bumpVersion(current, kind) {
  const v = parseVersion(current);
  let next;
  if (kind === 'major') {
    next = v.pre.length && !v.minor && !v.patch ? `${v.major}.0.0` : `${v.major + 1}.0.0`;
  } else if (kind === 'minor') {
    next = v.pre.length && !v.patch ? `${v.major}.${v.minor}.0` : `${v.major}.${v.minor + 1}.0`;
  } else if (kind === 'patch') {
    next = v.pre.length ? `${v.major}.${v.minor}.${v.patch}` : `${v.major}.${v.minor}.${v.patch + 1}`;
  } else {
    next = String(kind ?? '').replace(/^v/, '');
    parseVersion(next);
  }
  if (compareVersions(next, current) <= 0) {
    throw new Error(`Neue Version ${next} muss größer als die aktuelle Version ${current} sein`);
  }
  return next;
}

/** Line index range [start, end) of the "## …" section whose heading matches `test`. */
function findSection(lines, test) {
  const start = lines.findIndex((line) => line.startsWith('## ') && test(line));
  if (start < 0) return null;
  let end = start + 1;
  while (end < lines.length && !lines[end].startsWith('## ')) end++;
  return { start, end };
}

/** Release notes (Markdown body) of the given version, '' if CHANGELOG.md has no such section. */
export function changelogSection(text, version) {
  const lines = text.split('\n');
  const section = findSection(lines, (line) => line.startsWith(`## [${version}]`));
  return section ? lines.slice(section.start + 1, section.end).join('\n').trim() : '';
}

/** Version of the newest "## [x.y.z]" heading, as the app reads it (client/src/lib/version.ts). */
export function latestChangelogVersion(text) {
  return /^## \[(\d+\.\d+\.\d+[^\]]*)\]/m.exec(text)?.[1] ?? null;
}

/**
 * Turns the "## [Unreleased]" section into "## [version] – date". No new empty [Unreleased]
 * section is added, because the app would show it as an empty release.
 *
 * @returns the new changelog text and the release notes of the version
 */
export function releaseChangelog(text, version, date) {
  const lines = text.split('\n');
  if (findSection(lines, (line) => line.startsWith(`## [${version}]`))) {
    throw new Error(`CHANGELOG.md enthält bereits einen Abschnitt für ${version}`);
  }
  const section = findSection(lines, (line) => /^## \[unreleased\]/i.test(line));
  if (!section) {
    throw new Error('CHANGELOG.md hat keinen Abschnitt "## [Unreleased]" mit den Änderungen dieser Version');
  }
  const notes = lines.slice(section.start + 1, section.end).join('\n').trim();
  if (!notes) throw new Error('Der Abschnitt "## [Unreleased]" in CHANGELOG.md ist leer');
  lines[section.start] = `## [${version}] – ${date}`;
  return { text: lines.join('\n'), notes };
}

/** Plain text of a Markdown snippet: without links, bold and code marks. */
function plain(markdown) {
  return markdown
    .replace(/!?\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/(\*\*|__)(.+?)\1/g, '$2')
    .replace(/`([^`]*)`/g, '$1')
    .replace(/\s+/g, ' ')
    .trim();
}

/** News text for io-package.json: one line per top-level changelog bullet, at most `max` characters. */
export function newsText(notes, max = 1000) {
  const bullets = [];
  for (const line of notes.split('\n')) {
    const bullet = /^[-*]\s+(.*)$/.exec(line);
    if (bullet) bullets.push(plain(bullet[1]));
    // a wrapped line of the previous bullet (nested bullets are left out)
    else if (/^\s+\S/.test(line) && !/^\s+[-*]\s/.test(line) && bullets.length) {
      bullets[bullets.length - 1] += ` ${plain(line)}`;
    }
  }
  const text = (bullets.length ? bullets : [plain(notes)]).filter(Boolean).join('\n');
  return text.length > max ? `${text.slice(0, max - 1).trimEnd()}…` : text;
}

/**
 * Sets the version in io-package.json and puts its news first, keeping at most MAX_NEWS entries.
 * The text is English; Admin falls back to it for languages without a translation.
 */
export function updateIoPackage(ioPackage, version, text) {
  const news = { [version]: { en: text } };
  for (const [v, entry] of Object.entries(ioPackage.common.news ?? {})) {
    if (v !== version && Object.keys(news).length < MAX_NEWS) news[v] = entry;
  }
  return { ...ioPackage, common: { ...ioPackage.common, version, news } };
}

/** Sets `version` in a package.json or package-lock.json object. */
export function updatePackageVersion(pkg, version) {
  const next = { ...pkg, version };
  if (next.packages?.['']) next.packages = { ...next.packages, '': { ...next.packages[''], version } };
  return next;
}

/** Version stored in one of the VERSION_FILES. */
export function versionOf(file, json) {
  return file === 'io-package.json' ? json.common?.version : json.version;
}

/**
 * Problems with the versioning: all files must carry the same version, CHANGELOG.md and the
 * io-package.json news must describe it, and a release tag must match it.
 *
 * @param files map of VERSION_FILES to their parsed content
 * @param changelog content of CHANGELOG.md
 * @param tag optional git tag like "v1.2.3"
 */
export function checkVersions(files, changelog, tag) {
  const problems = [];
  const version = versionOf('package.json', files['package.json']);
  for (const file of VERSION_FILES) {
    const json = files[file];
    if (!json) continue;
    const found = versionOf(file, json);
    if (found !== version) problems.push(`${file}: Version ${found}, erwartet ${version}`);
    if (json.packages?.[''] && json.packages[''].version !== version) {
      problems.push(`${file}: packages[""].version ${json.packages[''].version}, erwartet ${version}`);
    }
  }
  const ioPackage = files['io-package.json'];
  if (ioPackage && !ioPackage.common?.news?.[version]?.en) {
    problems.push(`io-package.json: keine news für ${version}`);
  }
  const latest = latestChangelogVersion(changelog);
  if (latest !== version) {
    problems.push(`CHANGELOG.md: neueste Version ist ${latest ?? '(keine)'}, erwartet ${version}`);
  }
  if (tag !== undefined && tag !== `v${version}`) {
    problems.push(`Tag ${tag} passt nicht zur Version ${version} (erwartet v${version})`);
  }
  return problems;
}

/**
 * ioBroker repository file with this adapter, in the format of the official repositories. Admin
 * shows updates from it, and js-controller installs the listed version from npm.
 *
 * @param ioPackage parsed io-package.json
 * @param options.rawBase base URL of the raw files of this release, e.g. https://raw.githubusercontent.com/owner/repo/v1.2.3
 * @param options.published ISO date of the release
 * @returns the repository JSON text and the matching hash file text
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
