/**
 * Parsing of the changelog in README.md (the format of the ioBroker repository): the "## Changelog"
 * section holds one "### x.y.z (date)" entry per release, newest first, optionally with "#### "
 * sub-headings; a "### **WORK IN PROGRESS**" entry collects changes not released yet.
 */

/** One release of the changelog: version, date and its Markdown body. */
export interface Release {
  version: string;
  date: string;
  body: string;
}

/** Heading of a release entry: "1.5.0 (2026-12-10)" after the "### ". */
const RELEASE_HEADING = /^(\d+\.\d+\.\d+[^\s(]*)(?:\s+\(([^)]*)\))?\s*$/;

/** The "## Changelog" section of a README (up to the next "## " heading); the whole text without one. */
export function changelogOf(text: string): string {
  const start = text.search(/^##\s+changelog\s*$/im);
  if (start < 0) return text;
  const rest = text.slice(start).replace(/^.*\n/, '');
  const end = rest.search(/^## /m);
  return end < 0 ? rest : rest.slice(0, end);
}

/**
 * Splits a changelog into releases (newest first, as in the file). Entries are "### " headings at the
 * start of a line ("#### " sub-headings stay in the body); entries without a version (work in progress,
 * the placeholder inside the HTML comment) are left out.
 */
export function releasesOf(changelog: string): Release[] {
  return changelog
    .split(/^### (?!#)/m)
    .slice(1)
    .flatMap((block) => {
      const [head, ...rest] = block.split('\n');
      const m = RELEASE_HEADING.exec(head.trim());
      return m ? [{ version: m[1], date: m[2] ?? '', body: rest.join('\n').trim() }] : [];
    });
}
