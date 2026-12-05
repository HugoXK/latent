import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../../..", import.meta.url));
const cli = join(root, "apps/cli/src/index.ts");
const dir = mkdtempSync(join(tmpdir(), "latent-eval-collisions-"));
const labelsPath = join(root, "data/eval/collision-labels.json");

function run(args: string[]) {
  return spawnSync(process.execPath, ["--import", "tsx", cli, ...args], {
    cwd: root,
    env: { ...process.env, LATENT_DB_PATH: ":memory:" },
    encoding: "utf8",
  });
}

test("eval collisions reports the labelled baseline", () => {
  const result = run(["eval", "collisions", "--json"]);
  assert.equal(result.status, 0, result.stderr);
  const envelope = JSON.parse(result.stdout) as {
    ok: boolean;
    command: string;
    data: {
      labelled: number;
      n: number;
      recall: number;
      false_positive_rate: number;
      unchecked_share: number;
      ci: { recall: [number, number]; fpr: [number, number] };
      misclassified: Array<{ candidate: string; expected: string; actual: string }>;
    };
  };
  assert.equal(envelope.ok, true);
  assert.equal(envelope.command, "eval collisions");
  assert.equal(envelope.data.labelled, 36);
  assert.equal(envelope.data.n, 36);
  assert.equal(envelope.data.unchecked_share, 0);
  assert.equal(envelope.data.recall, 0.714);
  assert.equal(envelope.data.false_positive_rate, 0);
  // A report without the four interface misses would be the engine grading
  // itself: these are the pairs it cannot see yet.
  assert.equal(envelope.data.misclassified.length, 4);
  for (const miss of envelope.data.misclassified) {
    assert.equal(miss.expected, "collision");
    assert.equal(miss.actual, "distinct");
  }
});

test("--format md prints the metrics document", () => {
  const result = run(["eval", "collisions", "--format", "md"]);
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /^## Collision metrics/m);
  assert.match(result.stdout, /Recall: \*\*71\.4%\*\*/);
  assert.match(result.stdout, /Labelled pairs: \*\*36\*\*, checked: \*\*36\*\*/);
});

test("a label naming a prior the case does not have is refused", () => {
  const document = JSON.parse(readFileSync(labelsPath, "utf8")) as {
    labels: Array<{ prior_id: string }>;
  };
  document.labels[0]!.prior_id = "pa_does-not-exist";
  const broken = join(dir, "broken-labels.json");
  writeFileSync(broken, JSON.stringify(document, null, 2));

  const result = run(["eval", "collisions", "--labels", broken, "--json"]);
  assert.equal(result.status, 1);
  const envelope = JSON.parse(result.stderr) as {
    ok: boolean;
    error: { code: string; message: string };
  };
  assert.equal(envelope.ok, false);
  assert.equal(envelope.error.code, "INVALID_REPLAY_CASE");
  assert.match(envelope.error.message, /pa_does-not-exist is not in/);
});

test("a missing labels file is NOT_FOUND, not a zero baseline", () => {
  const result = run([
    "eval",
    "collisions",
    "--labels",
    join(dir, "missing.json"),
    "--json",
  ]);
  assert.equal(result.status, 2);
  const envelope = JSON.parse(result.stderr) as {
    error: { code: string; message: string };
  };
  assert.equal(envelope.error.code, "NOT_FOUND");
  assert.match(envelope.error.message, /collision labels not found/);
});

test("a positional argument is refused with the usage line", () => {
  const result = run(["eval", "collisions", "data/eval/collision-labels.json"]);
  assert.equal(result.status, 1);
  assert.match(
    result.stderr,
    /USAGE: latent eval collisions \[--labels <file>\] \[--cases <dir>\]/,
  );
});

test("--format bogus is refused", () => {
  const result = run(["eval", "collisions", "--format", "html", "--json"]);
  assert.equal(result.status, 1);
  const envelope = JSON.parse(result.stderr) as {
    error: { code: string; message: string };
  };
  assert.equal(envelope.error.code, "USAGE");
  assert.match(envelope.error.message, /--format must be one of md, json/);
});

test("--out is not a collisions flag", () => {
  const result = run(["eval", "collisions", "--out", join(dir, "r.json"), "--json"]);
  assert.equal(result.status, 1);
  const envelope = JSON.parse(result.stderr) as {
    error: { code: string; message: string };
  };
  assert.equal(envelope.error.code, "UNKNOWN_FLAG");
  assert.match(envelope.error.message, /unknown flag: --out/);
});
