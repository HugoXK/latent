/**
 * Check `path:line` citations in a markdown page against the tree.
 *
 * A citation is admitted only when the same doc line carries a second inline-code
 * span (a "needle") that actually occurs inside the cited range. A bare line
 * number resolves to whatever now sits there, so it cannot prove the sentence; a
 * needle turns a moved symbol into a failure instead of a silent lie.
 *
 * Codes, judged in this order: E-NOFILE (path missing) -> E-EOF (start or end past
 * the file's line count) -> E-NONEEDLE (no span besides the anchor) -> E-NEEDLE
 * (a needle is present but none occurs inside the range). The order is part of
 * the contract: a past-EOF anchor must not be reported as a content mismatch, and
 * a line with no needle must not be reported as a wrong needle.
 *
 * Usage:
 *   node --import tsx scripts/check-doc-anchors.ts            # every configured file
 *   node --import tsx scripts/check-doc-anchors.ts --file X   # one doc, for a base diff
 *   node --import tsx scripts/check-doc-anchors.ts --self-test
 */
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { resolve } from "node:path";

const ROOT = process.cwd();
const CONFIG_FILE = resolve(ROOT, "scripts/doc-anchors.json");
const FIXTURE_DIR = "scripts/test/fixtures/doc-anchors";
const ANCHOR_SOURCE = "([A-Za-z0-9_./-]+\\.(?:ts|tsx|json|md|js|mjs|py|yml|yaml)):(\\d+)(?:-(\\d+))?";
const FENCE = /^\s*```/;

type Code = "E-NOFILE" | "E-EOF" | "E-NONEEDLE" | "E-NEEDLE";

type Failure = {
  code: Code;
  doc: string;
  docLine: number;
  cited: string;
  detail: string;
};

type Anchor = { path: string; start: number; end: number; raw: string };

type DocResult = { failures: Failure[]; citations: number; targets: Set<string> };

/** Inline-code spans on one line, in order. */
function spans(text: string): string[] {
  const out: string[] = [];
  const re = /`([^`\n]+)`/g;
  let m = re.exec(text);
  while (m !== null) {
    const captured = m[1];
    if (captured !== undefined) out.push(captured);
    m = re.exec(text);
  }
  return out;
}

/** Every anchor token on one line. */
function anchorsOn(text: string): Anchor[] {
  const out: Anchor[] = [];
  const re = new RegExp(ANCHOR_SOURCE, "g");
  let m = re.exec(text);
  while (m !== null) {
    const path = m[1];
    const start = m[2];
    if (path !== undefined && start !== undefined) {
      const startLine = Number(start);
      const endLine = m[3] === undefined ? startLine : Number(m[3]);
      out.push({ path, start: startLine, end: endLine, raw: m[0] });
    }
    m = re.exec(text);
  }
  return out;
}

function isAnchorSpan(span: string): boolean {
  return new RegExp(ANCHOR_SOURCE).test(span);
}

/**
 * Lines of a doc that are not inside a fenced code block, each with its real
 * 1-based number. Keeping the number is what makes an `::error line=` point at
 * the citation in the file rather than at its position among the prose lines.
 */
function proseLines(docPath: string): Array<{ text: string; line: number }> {
  const out: Array<{ text: string; line: number }> = [];
  let inFence = false;
  const lines = readFileSync(resolve(ROOT, docPath), "utf8").split("\n");
  lines.forEach((line, index) => {
    if (FENCE.test(line)) {
      inFence = !inFence;
      return;
    }
    if (!inFence) out.push({ text: line, line: index + 1 });
  });
  return out;
}

function checkDoc(docPath: string): DocResult {
  const failures: Failure[] = [];
  const targets = new Set<string>();
  let citations = 0;

  let lines: Array<{ text: string; line: number }>;
  try {
    lines = proseLines(docPath);
  } catch (error) {
    // A manifest entry is edited by hand, so a typo must read as the same
    // E-NOFILE the citation path already produces, not as a Node stack (#565).
    failures.push({
      code: "E-NOFILE",
      doc: docPath,
      docLine: 1,
      cited: docPath,
      detail: `cannot read document: ${error instanceof Error ? error.message : String(error)}`,
    });
    return { failures, citations, targets };
  }

  lines.forEach(({ text: line, line: docLine }) => {
    const lineSpans = spans(line);
    for (const anchor of anchorsOn(line)) {
      citations += 1;
      targets.add(`${anchor.path}:${anchor.start}-${anchor.end}`);

      const target = resolve(ROOT, anchor.path);
      if (!existsSync(target)) {
        failures.push({
          code: "E-NOFILE",
          doc: docPath,
          docLine,
          cited: anchor.raw,
          detail: "cited path does not exist",
        });
        continue;
      }

      const targetLines = readFileSync(target, "utf8").split("\n");
      const total = targetLines.length;
      if (anchor.start < 1 || anchor.start > total || anchor.end > total) {
        failures.push({
          code: "E-EOF",
          doc: docPath,
          docLine,
          cited: anchor.raw,
          detail: `file has ${total} lines, anchor is ${anchor.start}-${anchor.end}`,
        });
        continue;
      }

      // A needle is any inline-code span on the doc line that is not itself an
      // anchor. The anchor never counts as its own needle.
      const needles = lineSpans.filter((s) => !isAnchorSpan(s));
      if (needles.length === 0) {
        failures.push({
          code: "E-NONEEDLE",
          doc: docPath,
          docLine,
          cited: anchor.raw,
          detail: "no inline-code span besides the anchor",
        });
        continue;
      }

      const range = targetLines.slice(anchor.start - 1, anchor.end).join("\n");
      if (!needles.some((needle) => range.includes(needle))) {
        const tried = needles.map((n) => JSON.stringify(n)).join(", ");
        failures.push({
          code: "E-NEEDLE",
          doc: docPath,
          docLine,
          cited: anchor.raw,
          detail: `no needle occurs in the range; tried ${tried}`,
        });
      }
    }
  });

  return { failures, citations, targets };
}

function report(docs: string[]): number {
  const failures: Failure[] = [];
  const targets = new Set<string>();
  let citations = 0;
  for (const doc of docs) {
    const result = checkDoc(doc);
    citations += result.citations;
    for (const target of result.targets) targets.add(target);
    for (const failure of result.failures) failures.push(failure);
  }
  for (const f of failures) {
    console.log(`::error file=${f.doc},line=${f.docLine}::${f.code} ${f.cited}: ${f.detail}`);
  }
  const word = docs.length === 1 ? "file" : "files";
  console.log(`${citations} citations / ${targets.size} distinct / ${docs.length} ${word} / ${failures.length} failed`);
  return failures.length === 0 ? 0 : 1;
}

function selfTest(): number {
  if (!existsSync(resolve(ROOT, FIXTURE_DIR))) {
    console.log("doc-anchors self-test: 0 fixtures / 0 as expected / 0 unexpected (no fixture dir)");
    return 0;
  }
  const fixtures = readdirSync(resolve(ROOT, FIXTURE_DIR))
    .filter((name) => name.endsWith(".md"))
    .sort();
  let asExpected = 0;
  let unexpected = 0;
  for (const name of fixtures) {
    const doc = `${FIXTURE_DIR}/${name}`;
    const marker = /<!--\s*expect:\s*([A-Za-z-]+|ok)\s*-->/.exec(readFileSync(resolve(ROOT, doc), "utf8"))?.[1];
    const got = checkDoc(doc).failures.map((f) => f.code).sort();
    const want = marker === undefined || marker === "ok" ? [] : [marker];
    if (JSON.stringify(got) === JSON.stringify(want)) {
      asExpected += 1;
      console.log(`  ok   ${name}: ${got.length === 0 ? "0 failed" : got.join(",")}`);
    } else {
      unexpected += 1;
      console.log(`  FAIL ${name}: want ${want.join(",") || "0 failed"}, got ${got.join(",") || "0 failed"}`);
    }
  }
  // #565: a manifest entry that names no file used to throw ENOENT from
  // `proseLines` before any `::error` line. The synthetic case pins the shape
  // that a hand-edited `scripts/doc-anchors.json` depends on.
  const manifestCase = {
    name: "(manifest) missing document",
    got: checkDoc(`${FIXTURE_DIR}/not-a-manifest-entry.md`)
      .failures.map((f) => f.code)
      .sort(),
    want: ["E-NOFILE"],
  };
  if (JSON.stringify(manifestCase.got) === JSON.stringify(manifestCase.want)) {
    asExpected += 1;
    console.log(`  ok   ${manifestCase.name}: ${manifestCase.got.join(",")}`);
  } else {
    unexpected += 1;
    console.log(
      `  FAIL ${manifestCase.name}: want ${manifestCase.want.join(",") || "0 failed"}, got ${manifestCase.got.join(",") || "0 failed"}`,
    );
  }
  const cases = fixtures.length + 1;
  console.log(`doc-anchors self-test: ${cases} fixtures / ${asExpected} as expected / ${unexpected} unexpected`);
  return unexpected === 0 ? 0 : 1;
}

function configuredFiles(): string[] {
  const raw = JSON.parse(readFileSync(CONFIG_FILE, "utf8")) as { files?: string[] };
  if (!Array.isArray(raw.files)) throw new Error("scripts/doc-anchors.json needs a files array");
  return raw.files;
}

const argv = process.argv.slice(2);
const fileIndex = argv.indexOf("--file");
let exitCode: number;
if (argv.includes("--self-test")) {
  exitCode = selfTest();
} else if (fileIndex === -1) {
  exitCode = report(configuredFiles());
} else {
  const value = argv[fileIndex + 1];
  if (value === undefined) {
    console.error("--file needs a path");
    exitCode = 2;
  } else {
    exitCode = report([value]);
  }
}
process.exit(exitCode);
