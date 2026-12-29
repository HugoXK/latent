import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { copyFileSync, existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

/**
 * `#579`: the CLI surface of the drill. The detailed state comparison lives in
 * the store test; here the contract is the envelope, the two typed refusals and
 * the fact that a real CLI-written database round-trips.
 */

const root = fileURLToPath(new URL("../../..", import.meta.url));
const cli = join(root, "apps/cli/src/index.ts");
const dir = mkdtempSync(join(tmpdir(), "latent-drill-cli-"));
const dbPath = join(dir, "cli.sqlite");
const backupPath = join(dir, "cli.bak");

test.after(() => {
  rmSync(dir, { recursive: true, force: true });
});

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

function dataOf<T>(stdout: string, command: string): T {
  const envelope = JSON.parse(stdout) as { ok: boolean; command: string; data: T };
  assert.equal(envelope.ok, true, `expected a success envelope: ${stdout}`);
  assert.equal(envelope.command, command);
  return envelope.data;
}

function failureOf(stderr: string): { error: { code: string; message: string } } {
  return JSON.parse(stderr) as { error: { code: string; message: string } };
}

function backup(): void {
  copyFileSync(dbPath, backupPath);
  for (const suffix of ["-wal", "-shm"]) {
    if (existsSync(`${dbPath}${suffix}`)) copyFileSync(`${dbPath}${suffix}`, `${backupPath}${suffix}`);
  }
}

test("the drill restores a CLI-written database and reports identical counts", () => {
  const capture = run(["capture", "a database worth restoring"]);
  assert.equal(capture.status, 0, capture.stderr);
  const fragment = dataOf<{ id: string }>(capture.stdout, "capture");
  const develop = run(["develop", fragment.id, "--json"]);
  assert.equal(develop.status, 0, develop.stderr);
  backup();

  const drill = run([
    "ops",
    "restore-drill",
    "--db",
    dbPath,
    "--backup",
    backupPath,
    "--json",
  ]);
  assert.equal(drill.status, 0, drill.stderr);
  const report = dataOf<{
    schema_version: {
      source: number;
      backup: number;
      restored: number;
      migrated: boolean;
    };
    tables: Record<string, { source: number; restored: number }>;
    representative: { idea_id: string; found: boolean; claims: number } | null;
    temporary_removed: boolean;
  }>(drill.stdout, "ops restore-drill");

  assert.deepEqual(report.schema_version, {
    source: report.schema_version.restored,
    backup: report.schema_version.restored,
    restored: report.schema_version.restored,
    migrated: false,
  });
  for (const [table, counts] of Object.entries(report.tables)) {
    assert.equal(counts.source, counts.restored, `${table} counts differ`);
  }
  assert.ok(report.tables["ideas"]!.source >= 1);
  assert.equal(report.representative?.found, true);
  assert.equal(report.temporary_removed, true);
});

test("a corrupt or absent backup is a typed refusal with empty stdout", () => {
  writeFileSync(backupPath, "not sqlite");
  const corrupt = run([
    "ops",
    "restore-drill",
    "--db",
    dbPath,
    "--backup",
    backupPath,
    "--json",
  ]);
  assert.equal(corrupt.status, 1);
  assert.equal(corrupt.stdout, "");
  assert.equal(failureOf(corrupt.stderr).error.code, "BACKUP_INTEGRITY_FAILED");

  const absent = run([
    "ops",
    "restore-drill",
    "--db",
    dbPath,
    "--backup",
    join(dir, "absent.bak"),
    "--json",
  ]);
  assert.equal(absent.status, 2);
  assert.equal(absent.stdout, "");
  assert.equal(failureOf(absent.stderr).error.code, "BACKUP_NOT_FOUND");

  const missingFlags = run(["ops", "restore-drill", "--db", dbPath, "--json"]);
  assert.equal(missingFlags.status, 1);
  assert.equal(failureOf(missingFlags.stderr).error.code, "USAGE");
});
