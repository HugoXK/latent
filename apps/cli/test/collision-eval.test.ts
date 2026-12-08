import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

/**
 * #193 AC4: the collision baseline has to be runnable, not only a function in
 * the package. `latent eval collisions` reads the labelled set, runs the same
 * `collisionReport` the product uses against the replay prior art, and reports
 * the checked denominator with the unchecked share kept apart.
 */

const root = fileURLToPath(new URL("../../..", import.meta.url));
const cli = join(root, "apps/cli/src/index.ts");

function run(args: string[]) {
  return spawnSync(process.execPath, ["--import", "tsx", cli, ...args], {
    cwd: root,
    env: { ...process.env, LATENT_DB_PATH: ":memory:" },
    encoding: "utf8",
  });
}

function envelopeOf<T>(stdout: string): {
  ok: boolean;
  command: string;
  data: T;
} {
  return JSON.parse(stdout) as { ok: boolean; command: string; data: T };
}

test("eval collisions reports recall and false positives on the labelled set", () => {
  const result = run([
    "eval",
    "collisions",
    "--labels",
    "data/eval/collision-labels.json",
    "--json",
  ]);
  assert.equal(result.status, 0, result.stderr);
  const payload = envelopeOf<{
    labelled: number;
    n: number;
    recall: number | null;
    false_positive_rate: number | null;
    ci: { recall: [number, number] | null; fpr: [number, number] | null };
    unchecked_share: number;
    misclassified: Array<{
      candidate: string;
      prior_id: string;
      expected: string;
      actual: string;
      evidence: string;
    }>;
  }>(result.stdout);

  assert.equal(payload.ok, true);
  assert.equal(payload.command, "eval collisions");
  assert.equal(payload.data.labelled, 36);
  assert.equal(payload.data.n, 36);
  assert.equal(payload.data.recall, 0.714);
  assert.equal(payload.data.false_positive_rate, 0);
  assert.deepEqual(payload.data.ci.recall, [0.454, 0.883]);
  assert.deepEqual(payload.data.ci.fpr, [0, 0.149]);
  assert.equal(payload.data.unchecked_share, 0);
  assert.equal(payload.data.misclassified.length, 4);
  assert.deepEqual(
    payload.data.misclassified.map((entry) => [
      entry.candidate,
      entry.prior_id,
      entry.expected,
      entry.actual,
    ]),
    [
      ["cand_ambitious", "pa_paper-strip", "collision", "distinct"],
      ["cand_002-ambitious", "pa_002-prior-2", "collision", "distinct"],
      ["cand_003-ambitious", "pa_003-prior-2", "collision", "distinct"],
      ["cand_004-ambitious", "pa_004-prior-2", "collision", "distinct"],
    ],
  );
  for (const entry of payload.data.misclassified) {
    assert.ok(entry.evidence.length > 0, "a miss names the prior-art evidence");
  }
});

test("eval collisions refuses a label that names no replay case", () => {
  const dir = mkdtempSync(join(tmpdir(), "latent-collisions-"));
  try {
    const labels = join(dir, "labels.json");
    writeFileSync(
      labels,
      JSON.stringify({
        version: 1,
        labels: [
          {
            case: "replay_missing",
            candidate: "cand_conservative",
            prior_id: "pa_none",
            label: "collision",
            kind: "mechanism",
            evidence: "nowhere",
          },
        ],
      }),
    );
    const result = run([
      "eval",
      "collisions",
      "--labels",
      labels,
      "--json",
    ]);
    assert.equal(result.status, 1, result.stderr);
    assert.equal(result.stdout, "", "a refusal writes nothing to stdout");
    const failure = JSON.parse(result.stderr) as {
      ok: boolean;
      command: string;
      error: { code: string; message: string; details?: { issues?: string[] } };
    };
    assert.equal(failure.ok, false);
    assert.equal(failure.command, "eval collisions");
    assert.equal(failure.error.code, "INVALID_LABELS");
    assert.ok(
      failure.error.details?.issues?.some((issue) =>
        issue.includes("unknown replay case"),
      ),
    );
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
