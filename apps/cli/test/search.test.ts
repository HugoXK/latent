import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { existsSync, rmSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { Store } from "@latent/store";
import { STORE_CORPUS_LIMIT } from "@latent/retrieval";

// #172 (B-first-step): `latent search` is the CLI half of the exposure. The one
// sentence the card pins is the honest one: a query the corpus says nothing
// about prints "No evidence found for this query" and nothing else.

const root = fileURLToPath(new URL("../../..", import.meta.url));
const cli = join(root, "apps/cli/src/index.ts");
const dbPath = join(tmpdir(), `latent-search-${process.pid}-${Date.now()}.sqlite`);

function run(args: string[]) {
  return spawnSync(process.execPath, ["--import", "tsx", cli, ...args], {
    cwd: root,
    env: {
      ...process.env,
      LATENT_DB_PATH: dbPath,
      LATENT_RECONSTRUCTOR: "template",
    },
    encoding: "utf8",
  });
}

function seeded(): void {
  // Two documents on purpose: with one, every query token is carried by 100% of
  // the corpus, so the distinctive-token rule (#172) marks all of it common and
  // nothing is ever a hit. The second document is what makes `arsenic` evidence.
  for (const content of [
    "a paper strip detects arsenic in drinking water",
    "a whole-cell sensor reports lead in soil",
  ]) {
    const captured = run(["capture", content]);
    assert.equal(captured.status, 0, captured.stderr);
  }
}

test("a zero-overlap query prints exactly one honest line", () => {
  seeded();
  const result = run(["search", "the weather in Shanghai"]);
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.stderr, "", "the honest answer is not a warning");
  assert.equal(result.stdout, "No evidence found for this query\n");
});

test("--json reports evidence_sufficiency none and the joined query", () => {
  seeded();
  const result = run(["search", "--json", "the", "weather", "in", "Shanghai"]);
  assert.equal(result.status, 0, result.stderr);
  const envelope = JSON.parse(result.stdout) as {
    ok: boolean;
    command: string;
    data: { query: string; hits: unknown[]; weak: unknown[]; no_match: boolean; evidence_sufficiency: string };
  };
  assert.equal(envelope.ok, true);
  assert.equal(envelope.command, "search");
  assert.equal(envelope.data.query, "the weather in Shanghai", "variadic words join with one space");
  assert.deepEqual(envelope.data.hits, []);
  assert.equal(envelope.data.no_match, true);
  assert.equal(envelope.data.evidence_sufficiency, "none");
});

test("a matching query is sufficient in the envelope", () => {
  seeded();
  const result = run(["search", "--json", "arsenic strip"]);
  assert.equal(result.status, 0, result.stderr);
  const envelope = JSON.parse(result.stdout) as {
    data: { hits: Array<{ id: string; score: number }>; evidence_sufficiency: string };
  };
  assert.equal(envelope.data.evidence_sufficiency, "sufficient");
  assert.ok(envelope.data.hits.length >= 1);
});

test("no query is a usage refusal that names the shape", () => {
  const result = run(["search"]);
  assert.equal(result.status, 1);
  const first = result.stderr.split("\n")[0] ?? "";
  assert.ok(first.startsWith("USAGE"), `first stderr line must be USAGE, got ${JSON.stringify(first)}`);
  // #340: the prefix the renderer adds is the only one; the literal no longer
  // carries one, so the line is pinned whole rather than matched as a substring.
  assert.match(result.stderr, /^USAGE: latent search <query>$/m);
});

test("--min-score outside [0, 1] is refused with the range", () => {
  const result = run(["search", "--min-score", "2", "arsenic"]);
  assert.equal(result.status, 1);
  const first = result.stderr.split("\n")[0] ?? "";
  assert.ok(first.startsWith("USAGE"), `first stderr line must be USAGE, got ${JSON.stringify(first)}`);
  assert.match(result.stderr, /minScore must be between 0 and 1/);
});

// #356: a floor is a plain decimal in [0, 1]. `Number("")` is 0 and
// `Number(true)` is 1, so the old check read a missing value as "no floor" and
// a bare flag as "floor 1". Each row below used to be accepted.
test("--min-score refuses anything that is not a plain decimal in [0, 1]", () => {
  const refused: Array<[string[], string]> = [
    [["--min-score=", "arsenic"], "USAGE: --min-score needs a value\n"],
    [["--min-score", " ", "arsenic"], "USAGE: minScore must be between 0 and 1\n"],
    [["--min-score", "1e-1", "arsenic"], "USAGE: minScore must be between 0 and 1\n"],
    [["--min-score", "0x1", "arsenic"], "USAGE: minScore must be between 0 and 1\n"],
    [["--min-score", "-0.1", "arsenic"], "USAGE: minScore must be between 0 and 1\n"],
    [["--min-score", "abc", "arsenic"], "USAGE: minScore must be between 0 and 1\n"],
    [["--min-score", "1.5", "arsenic"], "USAGE: minScore must be between 0 and 1\n"],
    [["arsenic", "--min-score"], "USAGE: --min-score needs a value\n"],
  ];
  for (const [args, line] of refused) {
    const result = run(["search", ...args]);
    assert.equal(result.status, 1, `${args.join(" ")} was accepted`);
    assert.equal(result.stdout, "");
    assert.equal(result.stderr, line);
  }
});

test("--min-score accepts the decimal edges 0 and 1", () => {
  seeded();
  for (const value of ["0", "1", "0.25", ".5", "1.0"]) {
    const result = run(["search", "--min-score", value, "--json", "arsenic strip"]);
    assert.equal(result.status, 0, `--min-score ${value}: ${result.stderr}`);
    const envelope = JSON.parse(result.stdout) as {
      data: { corpus_truncated: boolean };
    };
    assert.equal(envelope.data.corpus_truncated, false);
  }
});

// The store is written directly: 201 spawns would test the capture path, not
// the corpus boundary this card is about.
function fill(count: number, arsenicIndex: number): void {
  // The truncation cases need a known corpus; the file shares one database, so
  // each one starts from empty rather than inheriting the previous test's rows.
  for (const path of [dbPath, `${dbPath}-wal`, `${dbPath}-shm`]) {
    if (existsSync(path)) rmSync(path, { force: true });
  }
  const store = new Store(dbPath);
  try {
    for (let i = 0; i < count; i += 1) {
      store.putFragment({
        id: `frg_bulk${String(i).padStart(4, "0")}`,
        captured_at: new Date(Date.UTC(2026, 0, 1) + i * 1000).toISOString(),
        kind: "text",
        content:
          i === arsenicIndex
            ? "a paper strip detects arsenic in drinking water"
            : `an unrelated note about lab notebooks number ${i}`,
        privacy: "private",
      }, "local");
    }
  } finally {
    store.close();
  }
}

test("--json carries corpus_truncated true when the store is past the cap", () => {
  fill(STORE_CORPUS_LIMIT + 1, 0);
  const result = run(["search", "--json", "arsenic"]);
  assert.equal(result.status, 0, result.stderr);
  const envelope = JSON.parse(result.stdout) as {
    data: {
      hits: unknown[];
      evidence_sufficiency: string;
      corpus_truncated: boolean;
    };
  };
  assert.deepEqual(envelope.data.hits, []);
  assert.equal(envelope.data.evidence_sufficiency, "none");
  assert.equal(envelope.data.corpus_truncated, true);
});

test("the human output warns before it says nothing was found", () => {
  fill(STORE_CORPUS_LIMIT + 1, 0);
  const result = run(["search", "arsenic"]);
  assert.equal(result.status, 0, result.stderr);
  assert.equal(
    result.stdout,
    "Corpus truncated to the newest 200 fragments; older fragments were not searched.\nNo evidence found for this query\n",
  );
});

test("a complete corpus prints no warning", () => {
  fill(STORE_CORPUS_LIMIT, 0);
  const result = run(["search", "arsenic"]);
  assert.equal(result.status, 0, result.stderr);
  assert.doesNotMatch(result.stdout, /Corpus truncated/);
  assert.match(result.stdout, /arsenic/);
});
