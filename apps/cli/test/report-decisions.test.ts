import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { DatabaseSync } from "node:sqlite";

/**
 * `#203` AC4: `latent report decisions --json` answers how many ideas reached a
 * decision. The fixture is four ideas put in four states directly, because the
 * report reads status and nothing else; the verbs that reach those states are a
 * different AC and a different test.
 *
 * Red half at the unbroken tip: `report` is not a known command, so there is no
 * envelope and no decided share.
 */

const root = fileURLToPath(new URL("../../..", import.meta.url));
const cli = join(root, "apps/cli/src/index.ts");
const dbPath = join(tmpdir(), `latent-report-${process.pid}-${Date.now()}.sqlite`);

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

function seed(statuses: string[]): void {
  const ids: string[] = [];
  for (const [index] of statuses.entries()) {
    const captured = run(["capture", `A report fixture idea ${index}`, "--json"]);
    assert.equal(captured.status, 0, captured.stderr);
    const fragment = data<{ id: string }>(captured.stdout);
    const developed = run(["develop", fragment.id, "--json"]);
    assert.equal(developed.status, 0, developed.stderr);
    ids.push(data<{ id: string }>(developed.stdout).id);
  }
  const db = new DatabaseSync(dbPath);
  try {
    for (const [index, status] of statuses.entries()) {
      const id = ids[index];
      assert.ok(id, `fixture idea ${index} was captured`);
      db.prepare("UPDATE ideas SET status = ? WHERE id = ?").run(status, id);
    }
  } finally {
    db.close();
  }
}

test("report decisions counts parked, killed and briefed (#203 AC4)", () => {
  seed(["parked", "killed", "briefed", "developed"]);
  const report = run(["report", "decisions", "--json"]);
  assert.equal(report.status, 0, report.stderr);
  assert.deepEqual(data(report.stdout), {
    total: 4,
    parked: 1,
    killed: 1,
    briefed: 1,
    decided_share: 0.5,
  });
});

test("report decisions on an empty store is zero, not a division by zero (#203 AC4)", () => {
  const empty = join(tmpdir(), `latent-report-empty-${process.pid}-${Date.now()}.sqlite`);
  const result = spawnSync(process.execPath, ["--import", "tsx", cli, "report", "decisions", "--json"], {
    cwd: root,
    env: { ...process.env, LATENT_DB_PATH: empty },
    encoding: "utf8",
  });
  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(data(result.stdout), {
    total: 0,
    parked: 0,
    killed: 0,
    briefed: 0,
    decided_share: 0,
  });
  for (const path of [empty, `${empty}-wal`, `${empty}-shm`]) {
    if (existsSync(path)) rmSync(path, { force: true });
  }
});
