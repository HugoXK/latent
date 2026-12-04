import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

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
  assert.match(result.stderr, /usage: latent search <query>/);
});

test("--min-score outside [0, 1] is refused with the range", () => {
  const result = run(["search", "--min-score", "2", "arsenic"]);
  assert.equal(result.status, 1);
  const first = result.stderr.split("\n")[0] ?? "";
  assert.ok(first.startsWith("USAGE"), `first stderr line must be USAGE, got ${JSON.stringify(first)}`);
  assert.match(result.stderr, /minScore must be between 0 and 1/);
});
