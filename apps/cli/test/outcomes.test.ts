import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

/**
 * `#203` AC1's user path: park, kill and revive reachable from the CLI. The core
 * state machine and its audit events are already tested in
 * `packages/core/test/idea-outcomes.test.ts`; this file is about the verbs, the
 * previous-state revive and the refusal a killed idea produces.
 *
 * Red half at the unbroken tip: `park`, `kill` and `revive` are not commands, so
 * every case exits 1 with "unknown command" and nothing moves.
 */

const root = fileURLToPath(new URL("../../..", import.meta.url));
const cli = join(root, "apps/cli/src/index.ts");
const dbPath = join(tmpdir(), `latent-outcomes-${process.pid}-${Date.now()}.sqlite`);

function run(args: string[]) {
  return spawnSync(process.execPath, ["--import", "tsx", cli, ...args], {
    cwd: root,
    env: { ...process.env, LATENT_DB_PATH: dbPath, LATENT_RECONSTRUCTOR: "template" },
    encoding: "utf8",
  });
}

function data<T>(stdout: string): T {
  return (JSON.parse(stdout) as { data: T }).data;
}

function errorEnvelope(stderr: string): { code: string; message: string } {
  return (JSON.parse(stderr) as { error: { code: string; message: string } }).error;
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

test("park then revive returns the idea to where it was (#203 AC1)", () => {
  const ideaId = anIdea();

  const parked = run(["park", ideaId, "--reason", "waiting on the lab", "--yes", "--json"]);
  assert.equal(parked.status, 0, parked.stderr);
  assert.deepEqual(data(parked.stdout), { id: ideaId, status: "parked" });

  const revived = run(["revive", ideaId, "--json"]);
  assert.equal(revived.status, 0, revived.stderr);
  assert.deepEqual(data(revived.stdout), { id: ideaId, status: "developed" });
});

test("kill is terminal and a later park is a 409-shaped refusal (#203 AC1)", () => {
  const ideaId = anIdea();
  const killed = run(["kill", ideaId, "--reason", "the assumption was refuted", "--yes", "--json"]);
  assert.equal(killed.status, 0, killed.stderr);
  assert.deepEqual(data(killed.stdout), { id: ideaId, status: "killed" });

  const afterKill = run(["park", ideaId, "--reason", "second thoughts", "--yes", "--json"]);
  assert.equal(afterKill.status, 1);
  assert.equal(errorEnvelope(afterKill.stderr).code, "IDEA_INVALID_TRANSITION");
  assert.match(errorEnvelope(afterKill.stderr).message, /killed/);
});

test("revive refuses an idea that is not parked (#203 AC1)", () => {
  const ideaId = anIdea();
  const revived = run(["revive", ideaId, "--json"]);
  assert.equal(revived.status, 1);
  assert.equal(errorEnvelope(revived.stderr).code, "IDEA_INVALID_TRANSITION");
});
