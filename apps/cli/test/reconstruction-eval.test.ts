import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

/**
 * #194: `latent eval reconstruction` reports rates over what was shown, and the
 * `variant` command is the only thing that moves a numerator.
 *
 * The red half at the unbroken tip: `eval reconstruction` is not a subcommand, so
 * it exits 1 with a usage line instead of JSON, and `variant accept` is not a
 * command at all.
 */

const root = fileURLToPath(new URL("../../..", import.meta.url));
const cli = join(root, "apps/cli/src/index.ts");
const base = join(tmpdir(), `latent-reconstruction-${process.pid}-${Date.now()}`);
let counter = 0;

function freshDb(): string {
  counter += 1;
  return `${base}-${counter}.sqlite`;
}

function run(args: string[], db: string) {
  return spawnSync(process.execPath, ["--import", "tsx", cli, ...args], {
    cwd: root,
    env: { ...process.env, LATENT_DB_PATH: db },
    encoding: "utf8",
  });
}

function data<T>(stdout: string): T {
  return (JSON.parse(stdout) as { data: T }).data;
}

function cleanup(db: string): void {
  for (const path of [db, `${db}-wal`, `${db}-shm`]) {
    if (existsSync(path)) rmSync(path, { force: true });
  }
}

interface Metrics {
  shown: number;
  accepted: number;
  kept: number;
  edited: number;
  deleted: number;
  accept_rate: number;
  keep_rate: number;
  sample_size: number;
  low_sample: boolean;
  bias_note: string;
  mean_edit_size: number | null;
}

/** A developed idea, reached through the CLI so the events are the real ones. */
function developed(db: string): {
  ideaId: string;
  variant: string;
  variants: number;
} {
  const captured = run(["capture", "A collar that logs heat stress in the barn", "--json"], db);
  assert.equal(captured.status, 0, captured.stderr);
  const fragment = data<{ id: string }>(captured.stdout);
  const dev = run(["develop", fragment.id, "--json"], db);
  assert.equal(dev.status, 0, dev.stderr);
  const idea = data<{ id: string; hypotheses: Array<{ variant: string }> }>(dev.stdout);
  const variant = idea.hypotheses[0]?.variant;
  assert.ok(variant, "the fixture develops at least one hypothesis");
  // One showing per variant, so the denominator is the variant count the fake
  // developed, not the number of `develop` calls.
  return { ideaId: idea.id, variant, variants: idea.hypotheses.length };
}

test("no data reports zeros and a low sample instead of a confident rate", () => {
  const db = freshDb();
  try {
    const out = run(["eval", "reconstruction", "--days", "7", "--json"], db);
    assert.equal(out.status, 0, out.stderr);
    const metrics = data<Metrics>(out.stdout);
    assert.equal(metrics.shown, 0);
    assert.equal(metrics.accept_rate, 0);
    assert.equal(metrics.keep_rate, 0);
    assert.equal(metrics.low_sample, true);
    assert.match(metrics.bias_note, /样本不足，仅作方向参考/);

    const text = run(["eval", "reconstruction", "--days", "7"], db);
    assert.equal(text.status, 0, text.stderr);
    assert.match(text.stdout, /样本不足，仅作方向参考/);
    assert.match(text.stdout, /shown\s+0/);
  } finally {
    cleanup(db);
  }
});

test("develop is the denominator and an accept is not", () => {
  const db = freshDb();
  try {
    const { variants } = developed(db);
    const out = run(["eval", "reconstruction", "--json"], db);
    assert.equal(out.status, 0, out.stderr);
    const metrics = data<Metrics>(out.stdout);
    assert.equal(
      metrics.shown,
      variants,
      "one chance per variant the develop offered, and nothing from an accept",
    );
    assert.equal(metrics.accepted, 0);
    assert.equal(metrics.accept_rate, 0);
    assert.equal(metrics.low_sample, true);
  } finally {
    cleanup(db);
  }
});

test("each variant command writes one event, and only the last decision counts", () => {
  const db = freshDb();
  try {
    const { ideaId, variant, variants } = developed(db);

    const accepted = run(["variant", "accept", ideaId, variant, "--json"], db);
    assert.equal(accepted.status, 0, accepted.stderr);
    const first = data<{ event_id: string; event_type: string; decision: string }>(
      accepted.stdout,
    );
    assert.equal(first.event_type, "reconstruction.accepted");
    assert.equal(first.decision, "accept");

    const oneAccept = data<Metrics>(run(["eval", "reconstruction", "--json"], db).stdout);
    assert.equal(oneAccept.accepted, 1);
    assert.equal(
      oneAccept.accept_rate,
      Math.round((1 / variants) * 10_000) / 10_000,
      "the denominator stays the shown variants",
    );

    // The reviewer's counterexample: the same command twice. The second row is
    // written, but it is the same reconstruction, so it is still one decision.
    assert.equal(run(["variant", "accept", ideaId, variant, "--json"], db).status, 0);
    const again = data<Metrics>(run(["eval", "reconstruction", "--json"], db).stdout);
    assert.deepEqual(again, oneAccept, "a repeated decision does not move a count");

    // A changed mind replaces the earlier decision rather than adding to it.
    const edited = run(["variant", "edit", ideaId, variant, "--diff-size", "9", "--json"], db);
    assert.equal(edited.status, 0, edited.stderr);
    const editedMetrics = data<Metrics>(run(["eval", "reconstruction", "--json"], db).stdout);
    assert.equal(editedMetrics.shown, variants);
    assert.equal(editedMetrics.accepted, 0, "the edit superseded the accept");
    assert.equal(editedMetrics.edited, 1);
    assert.equal(editedMetrics.kept, 0);
    assert.equal(editedMetrics.accept_rate, 0);
    assert.equal(editedMetrics.mean_edit_size, 9);
  } finally {
    cleanup(db);
  }
});

test("a variant that is not one of the idea's hypotheses is refused and writes no event", () => {
  const db = freshDb();
  try {
    const { ideaId } = developed(db);
    const before = data<Metrics>(run(["eval", "reconstruction", "--json"], db).stdout);

    const refused = run(["variant", "accept", ideaId, "invented-variant", "--json"], db);
    assert.notEqual(refused.status, 0);

    const after = data<Metrics>(run(["eval", "reconstruction", "--json"], db).stdout);
    assert.deepEqual(after, before, "a refused decision must not enter the count");
  } finally {
    cleanup(db);
  }
});

test("a bad --days is a usage error, not a silently empty window", () => {
  const db = freshDb();
  try {
    for (const days of ["0", "-3", "2.5", "seven", " 7 ", "07", "7e0", "0x7"]) {
      const out = run(["eval", "reconstruction", "--days", days, "--json"], db);
      assert.notEqual(out.status, 0, `--days ${days} must be refused`);
    }
  } finally {
    cleanup(db);
  }
});
