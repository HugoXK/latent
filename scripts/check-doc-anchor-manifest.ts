/**
 * Check that `scripts/doc-anchors.json` registers every markdown page.
 *
 * `check-doc-anchors.ts` without `--file` reads only the manifest, so a page that
 * was never registered is silently never checked — the gate exits 0 while a whole
 * decision record is uncovered (`#642`, where `0083` sat outside the list).
 *
 * The rule here is deliberately total: every `docs/**\/*.md` page is listed in
 * `files`, or the gate is red. There is no waiver list. A page with no citations
 * costs one JSON line and passes the anchor gate at `0 citations`, so registration
 * is cheap; a waiver list would instead have to decide, per page, whether a page is
 * uncited or carries citations that no longer resolve — and that judgement is what
 * hid eight broken pages on `main` before this check existed (`#642` review).
 *
 * An entry that names no page on disk is red as well: an exclusion for a deleted
 * page, or a page re-created under an old name, must be noticed, not inherited.
 *
 * Usage:
 *   node --import tsx scripts/check-doc-anchor-manifest.ts
 *   node --import tsx scripts/check-doc-anchor-manifest.ts --self-test
 */
import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { join, relative, resolve } from "node:path";

const ROOT = process.cwd();
const CONFIG_FILE = resolve(ROOT, "scripts/doc-anchors.json");
const DOCS_DIR = resolve(ROOT, "docs");

type Manifest = { files?: unknown };

export type Audit = {
  unregistered: string[];
  stale: string[];
  duplicates: string[];
  malformed: string[];
};

/**
 * The audit, with the filesystem injected so the self-test states its own cases.
 *
 * `pages` are the repo-relative pages the gate is supposed to cover; `exists`
 * answers for an entry that may live outside `docs/` (`LESSONS.md`, `CHANGELOG.md`).
 */
export function auditManifest(
  manifest: Manifest,
  pages: string[],
  exists: (path: string) => boolean,
): Audit {
  const audit: Audit = { unregistered: [], stale: [], duplicates: [], malformed: [] };
  const entries = Array.isArray(manifest.files) ? manifest.files : [];
  const listed = new Set<string>();
  for (const [index, entry] of entries.entries()) {
    if (typeof entry !== "string" || entry.trim() === "" || !entry.endsWith(".md")) {
      audit.malformed.push(`entry ${index}: ${JSON.stringify(entry)}`);
      continue;
    }
    if (listed.has(entry)) {
      audit.duplicates.push(entry);
      continue;
    }
    listed.add(entry);
    if (!exists(entry)) audit.stale.push(entry);
  }
  audit.unregistered = pages.filter((page) => !listed.has(page));
  return audit;
}

function failureCount(audit: Audit): number {
  return (
    audit.unregistered.length + audit.stale.length + audit.duplicates.length + audit.malformed.length
  );
}

export function render(audit: Audit, pageCount: number): string[] {
  const lines: string[] = [];
  for (const path of audit.unregistered) {
    lines.push(`E-UNREGISTERED ${path}: not in scripts/doc-anchors.json files`);
  }
  for (const path of audit.stale) {
    lines.push(`E-STALE ${path}: in files, but no such page exists`);
  }
  for (const path of audit.duplicates) {
    lines.push(`E-DUPLICATE ${path}: listed more than once`);
  }
  for (const detail of audit.malformed) {
    lines.push(`E-MALFORMED ${detail}: files entries must be non-empty *.md paths`);
  }
  const bad = failureCount(audit);
  lines.push(
    `doc-anchor manifest: ${pageCount} pages / ${audit.unregistered.length} unregistered / ` +
      `${audit.stale.length} stale / ${audit.duplicates.length} duplicate / ` +
      `${audit.malformed.length} malformed`,
  );
  if (bad > 0) lines.push(`doc-anchor manifest: ${bad} failure(s)`);
  return lines;
}

function markdownPages(dir: string): string[] {
  const out: string[] = [];
  for (const name of readdirSync(dir)) {
    const full = join(dir, name);
    if (statSync(full).isDirectory()) out.push(...markdownPages(full));
    else if (name.endsWith(".md")) out.push(relative(ROOT, full).split("\\").join("/"));
  }
  return out.sort();
}

type Case = [label: string, manifest: Manifest, pages: string[], expected: number];

function selfTest(): number {
  const exists = (path: string): boolean =>
    ["docs/a.md", "docs/b.md", "LESSONS.md"].includes(path);
  const cases: Case[] = [
    ["every page listed", { files: ["docs/a.md", "docs/b.md", "LESSONS.md"] }, ["docs/a.md", "docs/b.md"], 0],
    ["a page nobody listed", { files: ["docs/a.md"] }, ["docs/a.md", "docs/b.md"], 1],
    ["an entry with no page behind it", { files: ["docs/a.md", "docs/zz.md"] }, ["docs/a.md"], 1],
    ["the same page listed twice", { files: ["docs/a.md", "docs/a.md"] }, ["docs/a.md"], 1],
    ["an entry that is not a path", { files: ["docs/a.md", 42] }, ["docs/a.md"], 1],
    ["an entry that is not markdown", { files: ["docs/a.txt"] }, [], 1],
    ["no pages and no entries", { files: [] }, [], 0],
    ["no files key at all", {}, ["docs/a.md"], 1],
    ["a page that only looks registered", { files: ["docs/A.md"] }, ["docs/a.md"], 1],
  ];
  let unexpected = 0;
  for (const [label, manifest, pages, expected] of cases) {
    const got = failureCount(auditManifest(manifest, pages, exists)) === 0 ? 0 : 1;
    if (got !== expected) {
      unexpected += 1;
      console.error(`self-test FAILED: ${label} (expected ${expected}, got ${got})`);
    }
  }
  console.log(
    `doc-anchor manifest self-test: ${cases.length} cases / ${cases.length - unexpected} as expected / ${unexpected} unexpected`,
  );
  return unexpected === 0 ? 0 : 1;
}

if (process.argv.includes("--self-test")) {
  process.exit(selfTest());
}

let manifest: Manifest;
try {
  manifest = JSON.parse(readFileSync(CONFIG_FILE, "utf8")) as Manifest;
} catch (error) {
  console.error(`E-CONFIG scripts/doc-anchors.json is not readable JSON: ${(error as Error).message}`);
  process.exit(2);
}
if (!Array.isArray(manifest.files)) {
  console.error("E-CONFIG scripts/doc-anchors.json needs a files array");
  process.exit(2);
}
const pages = markdownPages(DOCS_DIR);
const audit = auditManifest(manifest, pages, (path) => existsSync(resolve(ROOT, path)));
for (const line of render(audit, pages.length)) console.error(line);
process.exit(failureCount(audit) === 0 ? 0 : 1);
