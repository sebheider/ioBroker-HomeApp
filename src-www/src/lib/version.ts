/**
 * App version and release notes. Both come from the changelog of README.md in the project root, which
 * is bundled at build time: the version is its newest "### x.y.z (date)" entry (see lib/changelog.ts).
 */
import readme from '../../../README.md?raw';
import { changelogOf, releasesOf, type Release } from './changelog';

export type { Release } from './changelog';

/** Releases of this build, newest first. */
export function releases(): Release[] {
  return releasesOf(changelogOf(readme));
}

/** Version of this build, e.g. "1.5.0". */
export const VERSION = releases()[0]?.version ?? 'dev';
