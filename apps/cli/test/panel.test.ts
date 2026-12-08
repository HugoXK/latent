import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

/**
 * `#574`: the expert-panel kit must make a run reproducible without leaking a
 * hidden label, and must refuse a malformed sheet instead of averaging it away.
 */

const root = fileURLToPath(new URL("../../..", import.meta.url));
const cli = join(root, "apps/cli/src/index.ts");
const fixtures = join(root, "data/replay/fixtures/valid");

function run(args: string[]) {
  return spawnSync(process.execPath, ["--import", "tsx", cli, ...args], {
    cwd: root,
    env: { ...process.env, LATENT_DB_PATH: ":memory:" },
    encoding: "utf8",
  });
}

function data<T>(stdout: string): T {
  const envelope = JSON.parse(stdout) as { ok: boolean; data: T };
  assert.equal(envelope.ok, true);
  return envelope.data;
}

interface Card {
  case_id: string;
  statement: string;
  constraints: unknown[];
  candidates: string[];
}

interface RunRecord {
  run_id: string;
  seed: number;
  cases: Array<{ case_id: string; order: number }>;
  excluded: Array<{ case_id: string; reason: string }>;
}

test("export writes 16 eligible cards, excludes the four illustrative cases, and leaks no hidden field", () => {
  const dir = mkdtempSync(join(tmpdir(), "latent-panel-export-"));
  const out = join(dir, "run");
  try {
    const result = run([
      "eval",
      "panel",
      "export",
      "--suite",
      fixtures,
      "--out",
      out,
      "--seed",
      "42",
      "--run-id",
      "panel-test-42",
      "--json",
    ]);
    assert.equal(result.status, 0, result.stderr);
    const summary = data<{ cases: number; excluded: unknown[] }>(result.stdout);
    assert.equal(summary.cases, 16);
    assert.equal(summary.excluded.length, 4);

    const runRecord = JSON.parse(readFileSync(join(out, "run.json"), "utf8")) as RunRecord;
    assert.equal(runRecord.run_id, "panel-test-42");
    assert.equal(runRecord.seed, 42);
    assert.equal(runRecord.cases.length, 16);
    assert.deepEqual(
      runRecord.excluded.map((entry) => entry.reason),
      ["illustrative", "illustrative", "illustrative", "illustrative"],
    );

    const cards = readFileSync(join(out, "cards.jsonl"), "utf8")
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line) as Card);
    assert.equal(cards.length, 16);
    for (const card of cards) {
      const serialized = JSON.stringify(card);
      for (const forbidden of ["gate_labels", "collisions", "outcome", "seed_title", "owner", "illustrative"]) {
        assert.equal(serialized.includes(forbidden), false, `${forbidden} leaked`);
      }
      assert.equal(card.constraints.length > 0, true);
      assert.equal(card.candidates.length > 0, true);
    }

    // The same seed and run id reproduce the same order and shuffle.
    const again = join(dir, "again");
    const second = run([
      "eval",
      "panel",
      "export",
      "--suite",
      fixtures,
      "--out",
      again,
      "--seed",
      "42",
      "--run-id",
      "panel-test-42",
      "--json",
    ]);
    assert.equal(second.status, 0, second.stderr);
    assert.equal(
      readFileSync(join(out, "cards.jsonl"), "utf8"),
      readFileSync(join(again, "cards.jsonl"), "utf8"),
    );

    // A second export into the same directory is refused unless --force.
    const overwrite = run([
      "eval",
      "panel",
      "export",
      "--suite",
      fixtures,
      "--out",
      out,
      "--seed",
      "42",
      "--run-id",
      "panel-test-42",
      "--json",
    ]);
    assert.equal(overwrite.status, 1);
    assert.match(overwrite.stdout + overwrite.stderr, /panel run already exists/);

    const forced = run([
      "eval",
      "panel",
      "export",
      "--suite",
      fixtures,
      "--out",
      out,
      "--seed",
      "42",
      "--run-id",
      "panel-test-42",
      "--force",
      "--json",
    ]);
    assert.equal(forced.status, 0, forced.stderr);
    assert.equal(
      (JSON.parse(readFileSync(join(out, "run.json"), "utf8")) as RunRecord).run_id,
      "panel-test-42",
    );
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a score sheet with two reviewers and a third line produces agreement and arbitration", () => {
  const dir = mkdtempSync(join(tmpdir(), "latent-panel-score-"));
  const out = join(dir, "run");
  try {
    const exported = run([
      "eval",
      "panel",
      "export",
      "--suite",
      fixtures,
      "--out",
      out,
      "--seed",
      "7",
      "--run-id",
      "panel-score-7",
      "--json",
    ]);
    assert.equal(exported.status, 0, exported.stderr);
    const runRecord = JSON.parse(readFileSync(join(out, "run.json"), "utf8")) as RunRecord;
    const [first, second] = runRecord.cases;
    assert.ok(first !== undefined && second !== undefined);

    const line = (
      caseId: string,
      reviewer: string,
      level: number,
      decision: string,
      rationale: string,
      role?: "third",
    ) => ({
      run_id: runRecord.run_id,
      case_id: caseId,
      reviewer,
      level,
      decision,
      rationale,
      coi: "none",
      scored_at: "2026-12-08T00:00:00Z",
      ...(role === undefined ? {} : { role }),
    });
    const sheet = [
      line(first.case_id, "r1", 4, "advance", "first experiment: plate assay"),
      line(first.case_id, "r2", 1, "stop", "missing readout evidence"),
      line(first.case_id, "r3", 2, "stop", "missing readout evidence", "third"),
      line(second.case_id, "r1", 3, "advance", "plausible"),
      line(second.case_id, "r2", 3, "advance", "plausible"),
    ];
    const scores = join(dir, "scores.jsonl");
    writeFileSync(scores, sheet.map((entry) => JSON.stringify(entry)).join("\n") + "\n");

    const scored = run([
      "eval",
      "panel",
      "score",
      "--run",
      join(out, "run.json"),
      "--scores",
      scores,
      "--json",
    ]);
    assert.equal(scored.status, 0, scored.stderr);
    const summary = data<{
      scored: number;
      agreement: number;
      arbitrated: number;
      disagreements: Array<{ case_id: string; final: string; resolved_by: string | null }>;
    }>(scored.stdout);
    assert.equal(summary.scored, 2);
    assert.equal(summary.agreement, 0.5);
    assert.equal(summary.arbitrated, 1);
    assert.equal(summary.disagreements[0]?.final, "stop");
    assert.equal(summary.disagreements[0]?.resolved_by, "third_reviewer");

    const markdown = run([
      "eval",
      "panel",
      "score",
      "--run",
      join(out, "run.json"),
      "--scores",
      scores,
      "--format",
      "md",
    ]);
    assert.equal(markdown.status, 0, markdown.stderr);
    assert.match(markdown.stdout, /95% CI/);
    assert.match(markdown.stdout, /missing readout evidence/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("an unresolved case reports stop and names the open question through the CLI", () => {
  const dir = mkdtempSync(join(tmpdir(), "latent-panel-unresolved-"));
  const out = join(dir, "run");
  try {
    const exported = run([
      "eval",
      "panel",
      "export",
      "--suite",
      fixtures,
      "--out",
      out,
      "--seed",
      "13",
      "--run-id",
      "panel-unresolved-13",
      "--json",
    ]);
    assert.equal(exported.status, 0, exported.stderr);
    const runRecord = JSON.parse(readFileSync(join(out, "run.json"), "utf8")) as RunRecord;
    const first = runRecord.cases[0];
    assert.ok(first !== undefined);
    // Two first-pass reviewers split, and no third line: the case is never
    // arbitrated. The kit used to record final: "unresolved" here, which is not
    // a decision, and could not tell this apart from a third reviewer voting
    // against both.
    const sheet = [
      {
        run_id: runRecord.run_id,
        case_id: first.case_id,
        reviewer: "r1",
        level: 5,
        decision: "advance",
        rationale: "plate-reader readout",
        coi: "none",
        scored_at: "2026-12-08T00:00:00Z",
      },
      {
        run_id: runRecord.run_id,
        case_id: first.case_id,
        reviewer: "r2",
        level: 3,
        decision: "advance",
        rationale: "qualitative readout only",
        coi: "none",
        scored_at: "2026-12-08T00:00:00Z",
      },
    ];
    const scores = join(dir, "scores.jsonl");
    writeFileSync(scores, sheet.map((entry) => JSON.stringify(entry)).join("\n") + "\n");

    const scored = run([
      "eval",
      "panel",
      "score",
      "--run",
      join(out, "run.json"),
      "--scores",
      scores,
      "--json",
    ]);
    assert.equal(scored.status, 0, scored.stderr);
    const summary = data<{
      unresolved: number;
      disagreements: Array<{
        case_id: string;
        final: string;
        resolved_by: string | null;
        unresolved_reason: string | null;
        open_question: string | null;
      }>;
    }>(scored.stdout);
    assert.equal(summary.unresolved, 1);
    assert.equal(summary.disagreements[0]?.final, "stop");
    assert.equal(summary.disagreements[0]?.resolved_by, null);
    assert.equal(summary.disagreements[0]?.unresolved_reason, "never_arbitrated");
    assert.match(summary.disagreements[0]?.open_question ?? "", /^case .*: advance \(level 5\) vs advance \(level 3\)/);

    const markdown = run([
      "eval",
      "panel",
      "score",
      "--run",
      join(out, "run.json"),
      "--scores",
      scores,
      "--format",
      "md",
    ]);
    assert.equal(markdown.status, 0, markdown.stderr);
    assert.match(markdown.stdout, /- final: stop \(unresolved: never_arbitrated\)/);
    assert.match(markdown.stdout, /- open question: case /);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a level/decision mismatch is refused with INVALID_PANEL_SCORE, not counted", () => {
  const dir = mkdtempSync(join(tmpdir(), "latent-panel-invalid-"));
  const out = join(dir, "run");
  try {
    const exported = run([
      "eval",
      "panel",
      "export",
      "--suite",
      fixtures,
      "--out",
      out,
      "--seed",
      "9",
      "--run-id",
      "panel-invalid-9",
      "--json",
    ]);
    assert.equal(exported.status, 0, exported.stderr);
    const runRecord = JSON.parse(readFileSync(join(out, "run.json"), "utf8")) as RunRecord;
    const caseId = runRecord.cases[0]?.case_id;
    assert.ok(caseId !== undefined);
    const scores = join(dir, "scores.jsonl");
    writeFileSync(
      scores,
      `${JSON.stringify({
        run_id: runRecord.run_id,
        case_id: caseId,
        reviewer: "r1",
        level: 1,
        decision: "advance",
        rationale: "contradiction",
        coi: "none",
        scored_at: "2026-12-08T00:00:00Z",
      })}\n`,
    );
    const scored = run([
      "eval",
      "panel",
      "score",
      "--run",
      join(out, "run.json"),
      "--scores",
      scores,
      "--json",
    ]);
    assert.equal(scored.status, 1);
    assert.match(scored.stdout + scored.stderr, /INVALID_PANEL_SCORE/);
    assert.match(scored.stdout + scored.stderr, /PANEL_DECISION_MISMATCH/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
