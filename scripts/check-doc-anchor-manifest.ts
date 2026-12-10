/**
 * Check that `scripts/doc-anchors.json` accounts for every markdown page.
 *
 * `check-doc-anchors.ts` without `--file` only reads the manifest, so a page that
 * was never registered is silently never checked — the gate exits 0 while a whole
 * decision record is uncovered (`#642`, where `0083` sat outside the list).
 *
 * A page is accounted for when it is listed in `files`, or in `exclude` with a
 * non-empty `why`. Neither is a failure that names the path: the point is that
 * forgetting to register a page costs a red gate, not a silent blind spot.
 *
 * Usage:
 *   node --import tsx scripts/check-doc-anchor-manifest.ts
 *   node --import tsx scripts/check-doc-anchor-manifest.ts --self-test
 */
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join, relative, resolve } from "node:path";

const ROOT = process.cwd();
const CONFIG_FILE = resolve(ROOT, "scripts/doc-anchors.json");
const DOCS_DIR = resolve(ROOT, "docs");

type Manifest = { files?: string[]; exclude?: { path?: string; why?: string }[] };

function markdownFiles(dir: string): string[] {
  const out: string[] = [];
  for (const name of readdirSync(dir)) {
    const full = join(dir, name);
    if (statSync(full).isDirectory()) out.push(...markdownFiles(full));
    else if (name.endsWith(".md")) out.push(relative(ROOT, full).split("\\").join("/"));
  }
  return out.sort();
}

/** The audit itself: which pages are in neither `files` nor a justified `exclude`. */
export function auditManifest(manifest: Manifest, docs: string[]): { unregistered: string[]; unjustified: string[] } {
  const listed = new Set(manifest.files ?? []);
  const excluded = new Map<string, string>();
  const unjustified: string[] = [];
  for (const entry of manifest.exclude ?? []) {
    if (typeof entry.path !== "string" || entry.path === "") continue;
    const why = typeof entry.why === "string" ? entry.why.trim() : "";
    if (why === "") unjustified.push(entry.path);
    else excluded.set(entry.path, why);
  }
  const unregistered = docs.filter((doc) => !listed.has(doc) && !excluded.has(doc));
  return { unregistered, unjustified };
}

function audit(manifest: Manifest, docs: string[]): number {
  const { unregistered, unjustified } = auditManifest(manifest, docs);
  for (const path of unregistered) {
    console.error(`E-UNREGISTERED ${path}: not in scripts/doc-anchors.json files, and not in exclude with a why`);
  }
  for (const path of unjustified) {
    console.error(`E-NOWHY ${path}: listed in exclude without a non-empty why`);
  }
  if (unregistered.length + unjustified.length > 0) {
    console.error(`doc-anchor manifest: ${docs.length} pages / ${unregistered.length} unregistered / ${unjustified.length} excluded without a why`);
    return 1;
  }
  console.log(`doc-anchor manifest: ${docs.length} pages / ${unregistered.length} unregistered / 0 without a why`);
  return 0;
}

function selfTest(): number {
  const docs = ["docs/a.md", "docs/decisions/0083-server-exposure.md"];
  const listed = { files: ["docs/a.md", "docs/decisions/0083-server-exposure.md"] };
  const excluded = { files: ["docs/a.md"], exclude: [{ path: "docs/decisions/0083-server-exposure.md", why: "measured separately in #641" }] };
  const emptyWhy = { files: ["docs/a.md"], exclude: [{ path: "docs/decisions/0083-server-exposure.md", why: "  " }] };
  const cases: [string, Manifest, string[]][] = [
    ["a missing page is named", { files: ["docs/a.md"] }, docs],
    ["all pages listed", listed, docs],
    ["a page excluded with a why", excluded, docs],
    ["a page excluded without a why", emptyWhy, docs],
  ];
  let unexpected = 0;
  for (const [label, manifest, input] of cases) {
    const result = auditManifest(manifest, input);
    const expected = label === "all pages listed" || label === "a page excluded with a why" ? 0 : 1;
    const got = result.unregistered.length + result.unjustified.length > 0 ? 1 : 0;
    if (got !== expected) {
      unexpected += 1;
      console.error(`self-test FAILED: ${label} (expected ${expected}, got ${got})`);
    }
  }
  console.log(`doc-anchor manifest self-test: ${cases.length} cases / ${cases.length - unexpected} as expected / ${unexpected} unexpected`);
  return unexpected === 0 ? 0 : 1;
}

if (process.argv.includes("--self-test")) {
  process.exit(selfTest());
}
const manifest = JSON.parse(readFileSync(CONFIG_FILE, "utf8")) as Manifest;
if (!Array.isArray(manifest.files)) {
  console.error("scripts/doc-anchors.json needs a files array");
  process.exit(2);
}
process.exit(audit(manifest, markdownFiles(DOCS_DIR)));
