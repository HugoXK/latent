import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

/**
 * `#203` AC3's CLI half: `latent followup add` records a note with a due date and
 * `latent followup list` prints the ones that are due. The clock is passed with
 * `--now`, so the `now >= due_at` boundary is exact and the test does not sleep.
 * Nothing here creates a 30/90-day follow-up: that scheduling does not exist yet.
 *
 * Red half at the unbroken tip: `followup` is not a known command, so the add
 * exits non-zero with "unknown command" and there is nothing to list.
 */

const root = fileURLToPath(new URL("../../..", import.meta.url));
const cli = join(root, "apps/cli/src/index.ts");
const dbPath = join(tmpdir(), `latent-followup-${process.pid}-${Date.now()}.sqlite`);

function run(args: string[]) {
  return spawnSync(process.execPath, ["--import", "tsx", cli, ...args], {
    cwd: root,
    env: { ...process.env, LATENT_DB_PATH: dbPath },
    encoding: "utf8",
  });
}

function data<T>(stdout: string): T {
  return (JSON.parse(stdout) as { data: T }).data;
}

test.after(() => {
  for (const path of [dbPath, `${dbPath}-wal`, `${dbPath}-shm`]) {
    if (existsSync(path)) rmSync(path, { force: true });
  }
});

function anIdea(): string {
  const captured = run(["capture", "A collar that logs heat stress in the barn", "--json"]);
  assert.equal(captured.status, 0, captured.stderr);
  const fragment = data<{ id: string }>(captured.stdout);
  const developed = run(["develop", fragment.id, "--json"]);
  assert.equal(developed.status, 0, developed.stderr);
  return data<{ id: string }>(developed.stdout).id;
}

test("followup add records a note and list shows it only when due (#203 AC3)", () => {
  const ideaId = anIdea();

  const added = run([
    "followup",
    "add",
    ideaId,
    "--due",
    "2026-05-01T00:00:00.000Z",
    "--note",
    "revisit the assumption ledger",
    "--json",
  ]);
  assert.equal(added.status, 0, added.stderr);
  const recorded = data<{ id: string; idea_id: string; due_at: string; note: string }>(added.stdout);
  assert.match(recorded.id, /^fu_/);
  assert.equal(recorded.idea_id, ideaId);
  assert.equal(recorded.note, "revisit the assumption ledger");

  const before = run(["followup", "list", "--now", "2026-04-30T00:00:00.000Z", "--json"]);
  assert.equal(before.status, 0, before.stderr);
  assert.deepEqual(data<unknown[]>(before.stdout), []);

  const onDue = run(["followup", "list", "--now", "2026-05-01T00:00:00.000Z", "--json"]);
  assert.equal(onDue.status, 0, onDue.stderr);
  const due = data<Array<{ id: string; note: string }>>(onDue.stdout);
  assert.equal(due.length, 1);
  assert.equal(due[0]?.id, recorded.id);
  assert.equal(due[0]?.note, "revisit the assumption ledger");
});

test("followup add refuses a missing --due and a missing note (#203 AC3)", () => {
  const ideaId = anIdea();
  const withoutDue = run(["followup", "add", ideaId, "--note", "x", "--json"]);
  assert.notEqual(withoutDue.status, 0);
  assert.match(withoutDue.stderr, /--due/);

  const withoutNote = run(["followup", "add", ideaId, "--due", "2026-05-01T00:00:00.000Z", "--json"]);
  assert.notEqual(withoutNote.status, 0);
  assert.match(withoutNote.stderr, /--note/);
});

test("followup add is idempotent for the same idea, due date and note (#203 AC3)", () => {
  const ideaId = anIdea();
  const first = run([
    "followup",
    "add",
    ideaId,
    "--due",
    "2026-07-01T00:00:00.000Z",
    "--note",
    "the same reminder",
    "--json",
  ]);
  assert.equal(first.status, 0, first.stderr);
  const second = run([
    "followup",
    "add",
    ideaId,
    "--due",
    "2026-07-01T00:00:00.000Z",
    "--note",
    "the same reminder",
    "--json",
  ]);
  assert.equal(second.status, 0, second.stderr);
  assert.equal(
    data<{ id: string }>(second.stdout).id,
    data<{ id: string }>(first.stdout).id,
  );
});

test("followup add refuses an unknown idea and writes no row (#203 AC3)", () => {
  const refused = run([
    "followup",
    "add",
    "idea_missing",
    "--due",
    "2026-07-01T00:00:00.000Z",
    "--note",
    "x",
    "--json",
  ]);
  assert.notEqual(refused.status, 0);
  assert.match(refused.stderr, /NOT_FOUND/);

  const listed = run(["followup", "list", "--now", "2026-01-01T00:00:00.000Z", "--json"]);
  assert.equal(listed.status, 0, listed.stderr);
  assert.deepEqual(data<unknown[]>(listed.stdout), []);
});

test("a bare --due date is UTC midnight; an offset keeps its instant (#203 AC3)", () => {
  const ideaId = anIdea();
  const bare = run(["followup", "add", ideaId, "--due", "2026-06-01", "--note", "bare", "--json"]);
  assert.equal(bare.status, 0, bare.stderr);
  assert.equal(data<{ due_at: string }>(bare.stdout).due_at, "2026-06-01T00:00:00.000Z");

  const offset = run([
    "followup",
    "add",
    ideaId,
    "--due",
    "2026-06-01T00:00:00+08:00",
    "--note",
    "offset",
    "--json",
  ]);
  assert.equal(offset.status, 0, offset.stderr);
  assert.equal(data<{ due_at: string }>(offset.stdout).due_at, "2026-05-31T16:00:00.000Z");
});
