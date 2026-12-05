import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { SCHEMA_VERSION, Store } from "../src/index.js";

/**
 * `#206` — a migration must be un-losable. Three ways it can lose data, one test
 * each, plus the case that keeps the backup from becoming a tax on every open.
 */

const dir = mkdtempSync(join(tmpdir(), "latent-migrate-"));
test.after(() => {
  rmSync(dir, { recursive: true, force: true });
});

function sha256(path: string): string {
  return createHash("sha256").update(readFileSync(path)).digest("hex");
}

function userVersion(path: string): number {
  const db = new DatabaseSync(path);
  try {
    const row = db.prepare("PRAGMA user_version").get() as { user_version: number };
    return Number(row.user_version);
  } finally {
    db.close();
  }
}

test("a migration that throws leaves the file byte-identical and no handle open", () => {
  const path = join(dir, "rollback.sqlite");
  // A pre-existing table the first migration also creates: the migration fails at
  // its first statement, which is the honest way to fail without a fault seam.
  const seed = new DatabaseSync(path);
  seed.exec("CREATE TABLE ideas (id TEXT PRIMARY KEY, data TEXT NOT NULL);");
  seed.exec("PRAGMA user_version = 0;");
  seed.close();
  const before = sha256(path);

  // Which statement fails is the migration's business; that it failed is the setup.
  assert.throws(() => new Store(path));

  // The bytes are the same as before the attempt: no half-applied step survived.
  assert.equal(sha256(path), before);
  // And the handle is gone: a plain open works, and the version did not advance.
  assert.equal(userVersion(path), 0);
});

test("opening a database from the future fails with a typed error naming the file", () => {
  const path = join(dir, "future.sqlite");
  const seed = new DatabaseSync(path);
  seed.exec(`PRAGMA user_version = ${String(SCHEMA_VERSION + 5)};`);
  seed.exec("CREATE TABLE ideas (id TEXT PRIMARY KEY, data TEXT NOT NULL);");
  seed.close();

  assert.throws(
    () => new Store(path),
    (error: Error & { code?: string }) => {
      assert.equal(error.code, "SCHEMA_VERSION_AHEAD");
      assert.match(error.message, /future\.sqlite/);
      assert.match(error.message, new RegExp(String(SCHEMA_VERSION + 5)));
      return true;
    },
  );
});

test("a migration takes a verified backup before it runs", () => {
  const path = join(dir, "backup.sqlite");
  // An empty file with no tables: the shipped migrations build the schema, so this
  // is the one case where a backup is taken and the migration succeeds.
  writeFileSync(path, "");
  new Store(path).close();

  const backups = readdirSync(dir).filter((name) => name.startsWith("backup.sqlite.bak-"));
  assert.equal(backups.length, 1, `one backup, got ${backups.join(", ")}`);
  const backup = join(dir, backups[0] ?? "");
  const check = new DatabaseSync(backup);
  try {
    const row = check.prepare("PRAGMA integrity_check").get() as { integrity_check: string };
    assert.equal(row.integrity_check, "ok");
    const version = check.prepare("PRAGMA user_version").get() as { user_version: number };
    assert.equal(Number(version.user_version), 0);
  } finally {
    check.close();
  }
  // The live database is at the shipped version; the backup is the pre-migration one.
  assert.equal(userVersion(join(dir, "backup.sqlite")), SCHEMA_VERSION);
});

test("opening a current database writes no backup", () => {
  const path = join(dir, "current.sqlite");
  new Store(path).close();
  const before = readdirSync(dir).filter((name) => name.startsWith("current.sqlite.bak-")).length;
  new Store(path).close();
  const after = readdirSync(dir).filter((name) => name.startsWith("current.sqlite.bak-")).length;
  assert.equal(after, before, "a second open at the same version must not copy the file again");
  assert.equal(after, 1, "the migration that built the schema took exactly one backup");
});
