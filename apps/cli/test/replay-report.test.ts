import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { cpSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

/**
 * `#192a`: `latent eval report --suite <dir>`. The card asked for the panel
 * report to carry an interval, so the test that matters is that a rate is never
 * printed alone — `agreement: 1` next to `[0.51, 1]` is the honest form.
 */

const root = fileURLToPath(new URL("../../..", import.meta.url));
const cli = join(root, "apps/cli/src/index.ts");
const fixtures = join(root, "data/replay/fixtures/valid");
const dir = mkdtempSync(join(tmpdir(), "latent-eval-report-"));
const dbPath = join(dir, "cli.sqlite");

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

interface CollisionStats {
  cases: number;
  available_cases: number;
  mean_precision: number | null;
  mean_recall: number | null;
}

interface Summary {
  suite: string;
  cases: number;
  agreement: number;
  wilson: { point: number; low: number; high: number };
  disagreements: Array<{
    case_id: string;
    misses: Array<{ axis: string; expected: string; actual: string }>;
  }>;
  illustrative: number;
  gate: {
    available_cases: number;
    compared_cases: number;
    compared: number;
    mean_agreement: number | null;
  };
  collision: CollisionStats & {
    illustrative: CollisionStats;
    registry: CollisionStats;
  };
}

function data<T>(stdout: string): T {
  const envelope = JSON.parse(stdout) as { ok: boolean; data: T };
  assert.equal(envelope.ok, true);
  return envelope.data;
}

test.after(() => rmSync(dir, { recursive: true, force: true }));

test("the report pairs the pass rate with its interval", () => {
  const result = run(["eval", "report", "--suite", fixtures, "--format", "json"]);
  assert.equal(result.status, 0, result.stderr);
  const summary = data<Summary>(result.stdout);

  assert.equal(summary.cases, 20);
  assert.equal(summary.agreement, 0.9);
  assert.equal(summary.wilson.point, 0.9);
  assert.ok(
    summary.wilson.low < 0.9,
    `twenty cases cannot support a lower bound of ${summary.wilson.low}`,
  );
  assert.ok(summary.wilson.high < 1);
  assert.equal(summary.disagreements.length, 2);
  assert.equal(
    summary.illustrative,
    4,
    "the shipped fixtures are illustrative, so the report says so",
  );
  assert.deepEqual(summary.gate, {
    available_cases: 20,
    compared_cases: 20,
    compared: 56,
    mean_agreement: 0.95,
  });
  assert.equal(summary.collision.cases, 20);
  assert.equal(summary.collision.available_cases, 20);
  assert.equal(summary.collision.mean_precision, 1);
  assert.equal(summary.collision.mean_recall, 0);
  assert.equal(summary.collision.illustrative.cases, 4);
  assert.equal(summary.collision.illustrative.available_cases, 4);
  assert.equal(summary.collision.registry.cases, 16);
  assert.equal(summary.collision.registry.available_cases, 16);
});

test("a disagreement is printed with both sides and the reason", () => {
  const suite = join(dir, "mixed");
  cpSync(fixtures, suite, { recursive: true });
  // A valid case whose fragment no candidate matches is a disagreement the
  // replay run already detects; the report must carry its reason through. The
  // gate axis is separate, so this adds a candidate miss without turning the
  // two held-out illustrative gate misses into something else.
  const target = join(suite, "igem-illustrative-001.json");
  const parsed = JSON.parse(readFileSync(target, "utf8")) as {
    fragment: { content: string };
  };
  parsed.fragment.content =
    "I want to build a completely unrelated thing: a poetry generator for birthday cards, written in Python, with no biology at all.";
  writeFileSync(target, `${JSON.stringify(parsed, null, 2)}\n`);

  const result = run(["eval", "report", "--suite", suite, "--json"]);
  assert.equal(result.status, 0, result.stderr);
  const summary = data<Summary>(result.stdout);

  assert.equal(summary.disagreements.length, 3);
  const disagreement = summary.disagreements.find(
    (entry) => entry.case_id === "replay_igem-illustrative-001",
  );
  assert.equal(disagreement?.misses.length, 1);
  assert.equal(disagreement?.misses[0]?.axis, "candidate");
  assert.equal(disagreement?.misses[0]?.expected, "seed candidate recovered");
  assert.match(disagreement?.misses[0]?.actual ?? "", /best overlap/);
  assert.equal(summary.agreement, 0.85);
  assert.ok(summary.wilson.high < 1, "disagreements are visible in the interval");
});

test("the markdown form leads with the interval, not the percentage", () => {
  const result = run(["eval", "report", "--suite", fixtures, "--format", "md"]);
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /agreement: 90\.0% \(95% CI /);
  assert.match(result.stdout, /illustrative: 4 of 20/);
  assert.match(
    result.stdout,
    /gate: 95\.0% mean agreement over 56 comparison\(s\)/,
  );
  assert.ok(result.stdout.includes("- collision: 20 of 20 case(s) available; mean precision 100.0%, mean recall 0.0%"));
  assert.ok(result.stdout.includes("- collision illustrative: 4 of 4 case(s) available; mean precision 100.0%, mean recall 0.0%"));
  assert.ok(result.stdout.includes("- collision registry: 16 of 16 case(s) available; mean precision 100.0%, mean recall 0.0%"));
});

test("the report refuses what it cannot report on", () => {
  const missing = run(["eval", "report"]);
  assert.notEqual(missing.status, 0);
  assert.match(missing.stderr, /--suite <dir>/);

  const cases = run(["eval", "report", "--cases", fixtures]);
  assert.notEqual(cases.status, 0);
  // `--cases` is not a report flag at all, so the refusal names the unknown flag
  // rather than pretending to read one.
  assert.match(cases.stderr, /unknown flag: --cases/);

  const wrongFlag = run(["eval", "replay", "--cases", fixtures, "--suite", fixtures]);
  assert.notEqual(wrongFlag.status, 0);
  assert.match(wrongFlag.stderr, /unknown flag: --suite/);

  const empty = join(dir, "empty");
  cpSync(fixtures, empty, { recursive: true });
  for (const name of readdirSync(empty).filter((name) => name.endsWith(".json"))) {
    rmSync(join(empty, name));
  }
  const noCases = run(["eval", "report", "--suite", empty]);
  assert.notEqual(noCases.status, 0);
  assert.match(noCases.stderr, /no cases/);
});
