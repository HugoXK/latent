import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { cpSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

/**
 * #16: the batch form of the replay harness. A suite run must be one command,
 * write a machine-readable report with a named miss per failure, and fail the
 * whole run when one case is broken — a skipped case would be an average that
 * hides it.
 */

const root = fileURLToPath(new URL("../../..", import.meta.url));
const cli = join(root, "apps/cli/src/index.ts");
const fixtures = join(root, "data/replay/fixtures/valid");
const dir = mkdtempSync(join(tmpdir(), "latent-replay-suite-"));
const out = join(dir, "report.json");
const dbPath = join(dir, "cli.sqlite");

function run(args: string[], env: Record<string, string> = {}) {
  return spawnSync(process.execPath, ["--import", "tsx", cli, ...args], {
    cwd: root,
    env: {
      ...process.env,
      LATENT_DB_PATH: dbPath,
      LATENT_RECONSTRUCTOR: "template",
      ...env,
    },
    encoding: "utf8",
  });
}

interface CollisionPopulation {
  cases: number;
  available_cases: number;
  mean_precision: number | null;
  mean_recall: number | null;
}

interface Report {
  generated_at: string;
  suite: string;
  cases: Array<{
    case_id: string;
    passed: boolean;
    misses: Array<{
      case_id: string;
      axis: string;
      expected: string;
      actual: string;
    }>;
    gate: {
      available: boolean;
      agreement: number | null;
      compared: number;
    };
    collision: {
      available: boolean;
      precision: number | null;
      recall: number | null;
    };
  }>;
  misses: Array<{ case_id: string; axis: string; expected: string; actual: string }>;
  totals: { cases: number; passed: number; failed: number };
  gate: {
    available_cases: number;
    compared_cases: number;
    compared: number;
    mean_agreement: number | null;
  };
  collision: CollisionPopulation & {
    illustrative: CollisionPopulation;
    registry: CollisionPopulation;
  };
}

test.after(() => rmSync(dir, { recursive: true, force: true }));

test("one command replays the shipped suite and writes the aggregate report", () => {
  const expected = readFileSync(join(root, "package.json"), "utf8");
  const script = (
    JSON.parse(expected) as { scripts: Record<string, string> }
  ).scripts["eval:replay"];
  assert.equal(
    script,
    "tsx apps/cli/src/index.ts eval replay --cases data/replay/fixtures/valid",
  );

  const result = run([
    "eval",
    "replay",
    "--cases",
    "data/replay/fixtures/valid",
    "--out",
    out,
  ]);
  assert.equal(result.status, 1, result.stderr);
  const firstLine = result.stdout.split("\n")[0];
  assert.equal(firstLine, "cases: 20");

  const report = JSON.parse(readFileSync(out, "utf8")) as Report;
  assert.equal(report.totals.cases, 20);
  assert.equal(report.totals.cases, report.cases.length);
  assert.equal(
    report.totals.passed + report.totals.failed,
    report.totals.cases,
  );
  assert.equal(report.totals.passed, 18);
  assert.equal(report.totals.failed, 2);
  assert.deepEqual(report.gate, {
    available_cases: 20,
    compared_cases: 20,
    compared: 56,
    mean_agreement: 0.95,
  });
  assert.equal(report.collision.cases, 20);
  assert.equal(report.collision.available_cases, 20);
  assert.equal(report.collision.mean_precision, 1);
  assert.equal(report.collision.mean_recall, 0);
  assert.equal(report.collision.illustrative.cases, 4);
  assert.equal(report.collision.illustrative.available_cases, 4);
  assert.equal(report.collision.registry.cases, 16);
  assert.equal(report.collision.registry.available_cases, 16);
  assert.deepEqual(
    report.cases.filter((item) => !item.passed).map((item) => item.case_id),
    ["replay_igem-illustrative-003", "replay_igem-illustrative-004"],
  );
  assert.equal(typeof report.generated_at, "string");
  for (const item of report.cases) {
    assert.match(
      item.case_id,
      /^replay_igem-(?:illustrative-00[1-4]|registry-0(?:0[1-9]|1[0-6]))$/,
    );
    assert.equal(typeof item.passed, "boolean");
    assert.ok(Array.isArray(item.misses));
    assert.equal(
      item.passed,
      item.misses.length === 0,
      "passed must be exactly 'no named miss'",
    );
    assert.equal("average" in item, false, "no average may stand in for a miss");
    assert.equal(item.gate.available, true);
    assert.ok(item.gate.compared > 0);
    assert.equal("average" in item.gate, false);
    assert.equal(item.collision.available, true);
    assert.equal(item.collision.precision, 1);
    assert.equal(item.collision.recall, 0);
  }
  for (const miss of report.misses) {
    assert.equal(typeof miss.case_id, "string");
    assert.ok(["candidate", "claims", "gate"].includes(miss.axis));
    assert.equal(typeof miss.expected, "string");
    assert.equal(typeof miss.actual, "string");
  }
});

test("one broken case fails the run with its case id instead of being skipped", () => {
  const broken = join(dir, "broken-suite");
  cpSync(fixtures, broken, { recursive: true });
  const victim = join(broken, "replay_igem-illustrative-002.json");
  const parsed = JSON.parse(readFileSync(victim, "utf8")) as Record<
    string,
    unknown
  >;
  delete parsed.expected_candidates;
  writeFileSync(victim, `${JSON.stringify(parsed, null, 2)}\n`);

  const result = run([
    "eval",
    "replay",
    "--cases",
    broken,
    "--out",
    join(dir, "broken-report.json"),
  ]);
  assert.equal(result.status, 1, result.stderr);
  assert.equal(result.stdout, "");
  assert.match(result.stderr, /replay case is invalid/);
  assert.match(result.stderr, /replay_igem-illustrative-002/);
  // The reason has to be readable: `ReplayIssue` is an object, so a bare
  // `${issue}` prints `[object Object]` (review finding 2 at `79dd032`).
  assert.doesNotMatch(result.stderr, /\[object Object\]/);
  assert.match(result.stderr, /\n {2}- [A-Z_]+ at \S+: \S/);
});

test("a case that misses names its axis and fails the whole run", () => {
  const missed = join(dir, "missed-suite");
  cpSync(fixtures, missed, { recursive: true });
  const victim = join(missed, "replay_igem-illustrative-002.json");
  const parsed = JSON.parse(readFileSync(victim, "utf8")) as {
    expected_candidates: Array<{ statement: string }>;
  };
  for (const candidate of parsed.expected_candidates) {
    candidate.statement = "qwertyuiop asdfghjkl zxcvbnm";
  }
  writeFileSync(victim, `${JSON.stringify(parsed, null, 2)}\n`);

  const outPath = join(dir, "missed-report.json");
  const result = run(["eval", "replay", "--cases", missed, "--out", outPath]);
  assert.equal(result.status, 1, result.stderr);
  assert.match(result.stdout, /^failed: 3$/m);

  const report = JSON.parse(readFileSync(outPath, "utf8")) as Report;
  assert.equal(report.totals.failed, 3);
  assert.equal(report.misses.length, 3);
  const victimMiss = report.misses.find(
    (miss) => miss.case_id === "replay_igem-illustrative-002",
  );
  assert.ok(victimMiss, "the report names the new miss");
  assert.equal(victimMiss.axis, "candidate");
  assert.equal(
    report.cases.find((item) => item.case_id === "replay_igem-illustrative-002")
      ?.misses.length,
    1,
  );

  // The Markdown path carries the same verdict and the same status.
  const md = run([
    "eval",
    "replay",
    "--cases",
    missed,
    "--out",
    join(dir, "missed-md-report.json"),
    "--format",
    "md",
  ]);
  assert.equal(md.status, 1, md.stderr);
  const lines = md.stdout.split("\n");
  const at = lines.indexOf("## Misses");
  assert.ok(at >= 0, "the Markdown report has a ## Misses section");
  assert.equal(
    lines.slice(at + 1).filter((line) => line.startsWith("- ")).length,
    report.misses.length,
  );
});

test("--out without --cases is refused instead of quietly ignored", () => {
  const result = run([
    "eval",
    "replay",
    "data/replay/fixtures/valid/igem-illustrative-001.json",
    "--out",
    join(dir, "ignored.json"),
  ]);
  assert.equal(result.status, 1, result.stderr);
  assert.match(result.stderr, /--out only applies to --cases/);
});

test("the Markdown section has exactly one line per JSON miss", () => {
  const jsonRun = run([
    "eval",
    "replay",
    "--cases",
    "data/replay/fixtures/valid",
    "--out",
    out,
  ]);
  assert.equal(jsonRun.status, 1, jsonRun.stderr);
  const report = JSON.parse(readFileSync(out, "utf8")) as Report;

  const md = run([
    "eval",
    "replay",
    "--cases",
    "data/replay/fixtures/valid",
    "--out",
    join(dir, "md-report.json"),
    "--format",
    "md",
  ]);
  assert.equal(md.status, 1, md.stderr);
  const lines = md.stdout.split("\n");
  const at = lines.indexOf("## Misses");
  assert.ok(at >= 0, "the Markdown report has a ## Misses section");
  const missLines = lines
    .slice(at + 1)
    .filter((line) => line.startsWith("- "));
  assert.equal(missLines.length, report.misses.length);
});

test("the directory form accepts --format json and keeps the same report", () => {
  const jsonOut = join(dir, "json-format-report.json");
  const result = run([
    "eval",
    "replay",
    "--cases",
    "data/replay/fixtures/valid",
    "--out",
    jsonOut,
    "--format",
    "json",
  ]);
  assert.equal(result.status, 1, result.stderr);
  const envelope = JSON.parse(result.stdout) as {
    ok: boolean;
    command: string;
    data: Report;
  };
  assert.equal(envelope.ok, true);
  assert.equal(envelope.command, "eval replay");
  assert.equal(envelope.data.totals.failed, 2);
  assert.deepEqual(envelope.data.gate, {
    available_cases: 20,
    compared_cases: 20,
    compared: 56,
    mean_agreement: 0.95,
  });
  assert.deepEqual(
    JSON.parse(readFileSync(jsonOut, "utf8")) as Report,
    envelope.data,
  );
});

test("an empty directory is a refusal, not a zero-case pass", () => {
  const empty = join(dir, "empty-suite");
  cpSync(fixtures, empty, { recursive: true });
  // Every case, not a named handful: the suite grows, and a test that empties
  // only the four illustrative ones silently stops being about an empty suite
  // the moment a fifth case is added (#192).
  for (const name of readdirSync(empty).filter((name) => name.endsWith(".json"))) {
    rmSync(join(empty, name), { force: true });
  }
  const result = run(["eval", "replay", "--cases", empty]);
  assert.equal(result.status, 1);
  assert.match(result.stderr, /replay suite has no cases/);
});

test("the single-file form accepts --format json as well as --json", () => {
  const result = run([
    "eval",
    "replay",
    "data/replay/fixtures/valid/igem-illustrative-001.json",
    "--format",
    "json",
  ]);
  assert.equal(result.status, 0, result.stderr);
  const envelope = JSON.parse(result.stdout) as {
    ok: boolean;
    command: string;
    data: { case_id: string };
  };
  assert.equal(envelope.ok, true);
  assert.equal(envelope.command, "eval replay");
  assert.equal(envelope.data.case_id, "replay_igem-illustrative-001");
});

test("the single-file form still answers one result and is unchanged", () => {
  const result = run([
    "eval",
    "replay",
    "data/replay/fixtures/valid/igem-illustrative-001.json",
    "--json",
  ]);
  assert.equal(result.status, 0, result.stderr);
  const envelope = JSON.parse(result.stdout) as {
    ok: boolean;
    command: string;
    data: { case_id: string; passed: boolean };
  };
  assert.equal(envelope.ok, true);
  assert.equal(envelope.command, "eval replay");
  assert.equal(envelope.data.case_id, "replay_igem-illustrative-001");
  assert.equal(typeof envelope.data.passed, "boolean");
});
