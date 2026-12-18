import test from "node:test";
import assert from "node:assert/strict";
import { createHash, randomBytes } from "node:crypto";
import {
  chmodSync,
  copyFileSync,
  existsSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import {
  RestoreDrillError,
  SCHEMA_VERSION,
  Store,
  restoreDrill,
} from "../src/index.js";
import type { Claim, Fragment, Idea } from "@latent/core";

/**
 * `#579`: a backup is only a backup once it has been restored. These tests use
 * real files, the real store and the real KEK path; nothing simulates the copy.
 */

const dir = mkdtempSync(join(tmpdir(), "latent-drill-"));
test.after(() => {
  rmSync(dir, { recursive: true, force: true });
});

const AT = "2026-12-08T00:00:00.000Z";

function fragment(id: string, content: string): Fragment {
  return {
    id,
    captured_at: AT,
    kind: "text",
    content,
    privacy: "private",
    schema_version: "1.0.0",
  };
}

function idea(id: string): Idea {
  return {
    id,
    version: 1,
    title: "Restore me",
    one_liner: "Restore me",
    status: "developed",
    hypotheses: [
      {
        id: `hyp_${id}`,
        variant: "conservative",
        statement: "The backup restores.",
        confidence: 0.5,
        confidence_basis: "C",
      },
    ],
    assumptions: [],
    claims: [],
    schema_version: "1.0.0",
  };
}

function claim(id: string): Claim {
  return {
    id,
    text: "A claim that must survive the restore.",
    status: "inferred",
    confidence: 0.5,
    confidence_basis: "C",
    sources: [],
  };
}

function seed(path: string, kek?: Buffer | null): void {
  const store = new Store(path, kek === undefined ? {} : { kek });
  try {
    store.putFragment(fragment("frg_drill000001", "a fragment"), "local");
    store.putIdea(idea("idea_drill00001"), "local");
    store.putClaims("idea_drill00001", [claim("clm_drill00001")], "local");
    store.appendEvent("idea.developed", "idea_drill00001", "local", { at: AT });
  } finally {
    store.close();
  }
}

function backupOf(source: string, backup: string): void {
  copyFileSync(source, backup);
  for (const suffix of ["-wal", "-shm"]) {
    if (existsSync(`${source}${suffix}`)) copyFileSync(`${source}${suffix}`, `${backup}${suffix}`);
  }
}

function sha256(path: string): string {
  return createHash("sha256").update(readFileSync(path)).digest("hex");
}

function drillTemps(): string[] {
  return readdirSync(tmpdir()).filter((name) => name.startsWith("latent-restore-"));
}

/** The backup file plus any SQLite sidecar that appeared next to it. */
function backupEntries(path: string): string[] {
  const name = basename(path);
  return readdirSync(dirname(path))
    .filter((entry) => entry === name || entry.startsWith(`${name}-`))
    .sort();
}

function drillError(code: string) {
  return (error: unknown): boolean => error instanceof RestoreDrillError && error.code === code;
}

test("a good backup restores with identical counts and reads an idea back", () => {
  const db = join(dir, "good.sqlite");
  const backup = join(dir, "good.bak");
  seed(db);
  backupOf(db, backup);
  const dbHash = sha256(db);

  const report = restoreDrill({ db, backup });
  assert.deepEqual(report.schema_version, {
    source: SCHEMA_VERSION,
    backup: SCHEMA_VERSION,
    restored: SCHEMA_VERSION,
    migrated: false,
  });
  for (const [table, counts] of Object.entries(report.tables)) {
    assert.equal(counts.source, counts.restored, `${table} counts differ`);
  }
  assert.ok(report.tables["ideas"]!.source >= 1);
  assert.ok(report.tables["claims"]!.source >= 1);
  assert.deepEqual(report.representative, {
    idea_id: "idea_drill00001",
    found: true,
    claims: 1,
    events: 1,
  });
  assert.equal(report.temporary_removed, true);
  assert.equal(sha256(db), dbHash, "the drill never writes the source");
  assert.equal(existsSync(backup), true, "the backup is kept");
});

test("#623 a live database and a backup one migration behind still restore", () => {
  // The ordinary state right after a build upgrade: nothing has opened the live
  // store yet, so both files sit one migration behind and the pair is intact.
  // The drill used to read the source's version, open the copy through `Store`
  // (which migrates it) and then refuse the pair as "changed during the drill".
  const db = join(dir, "behind.sqlite");
  const backup = join(dir, "behind.bak");
  seed(db);
  backupOf(db, backup);
  for (const path of [db, backup]) {
    const handle = new DatabaseSync(path);
    try {
      handle.exec(`PRAGMA user_version = ${String(SCHEMA_VERSION - 1)};`);
    } finally {
      handle.close();
    }
  }

  const report = restoreDrill({ db, backup });
  assert.equal(report.schema_version.backup, SCHEMA_VERSION - 1);
  assert.equal(report.schema_version.restored, SCHEMA_VERSION);
  assert.equal(report.schema_version.migrated, true, "the copy was migrated, not misjudged");
  for (const [table, counts] of Object.entries(report.tables)) {
    assert.equal(counts.source, counts.restored, `${table} counts differ`);
  }
});

test("a backup missing a row is BACKUP_RESTORE_MISMATCH and neither file is written", () => {
  const db = join(dir, "short.sqlite");
  const backup = join(dir, "short.bak");
  seed(db);
  backupOf(db, backup);
  const dbHash = sha256(db);

  // Mutate the copy, not the source: a real backup can be truncated by a
  // half-finished export, and the drill's job is to refuse it.
  const short = new DatabaseSync(backup);
  try {
    short.exec("DELETE FROM claims WHERE id = 'clm_drill00001';");
  } finally {
    short.close();
  }
  const backupHash = sha256(backup);
  const backupBefore = backupEntries(backup);
  const before = drillTemps();

  assert.throws(
    () => restoreDrill({ db, backup }),
    drillError("BACKUP_RESTORE_MISMATCH"),
  );
  assert.deepEqual(drillTemps(), before, "a refused drill leaves no temporary copy");
  assert.equal(sha256(db), dbHash, "the drill never writes the source");
  assert.equal(sha256(backup), backupHash, "the drill never writes the backup");
  assert.deepEqual(
    backupEntries(backup),
    backupBefore,
    "a refused drill leaves no -shm/-wal beside the backup",
  );
  assert.equal(existsSync(backup), true, "the refused backup is kept for inspection");
});

test("a backup on read-only media drills without writing beside it", () => {
  const media = mkdtempSync(join(dir, "ro-media-"));
  const db = join(dir, "ro-source.sqlite");
  const backup = join(media, "ro.bak");
  seed(db);
  backupOf(db, backup);
  const backupBefore = backupEntries(backup);

  chmodSync(media, 0o555);
  try {
    const report = restoreDrill({ db, backup });
    assert.equal(report.temporary_removed, true);
    assert.equal(report.representative?.found, true);
  } finally {
    chmodSync(media, 0o755);
  }
  assert.deepEqual(
    backupEntries(backup),
    backupBefore,
    "no -shm/-wal is created beside a backup that cannot be written to",
  );
  assert.equal(existsSync(backup), true, "the backup is kept");
});

test("a source database on read-only media drills without a false corrupt verdict", () => {
  const media = mkdtempSync(join(dir, "ro-source-media-"));
  const db = join(media, "live.sqlite");
  const backup = join(dir, "ro-source.bak");
  seed(db);
  backupOf(db, backup);
  const before = readdirSync(media).sort();

  chmodSync(media, 0o555);
  try {
    const report = restoreDrill({ db, backup });
    assert.deepEqual(report.integrity, { source: "ok", backup: "ok", restored: "ok" });
    assert.equal(report.representative?.found, true);
  } finally {
    chmodSync(media, 0o755);
  }
  assert.deepEqual(
    readdirSync(media).sort(),
    before,
    "no -shm/-wal is created beside a source database that cannot be written to",
  );
});

test("a clean drill leaves the source directory's entry list untouched", () => {
  const media = mkdtempSync(join(dir, "src-entries-"));
  const db = join(media, "live.sqlite");
  const backup = join(dir, "src-entries.bak");
  seed(db);
  backupOf(db, backup);
  const before = readdirSync(media).sort();

  const report = restoreDrill({ db, backup });
  assert.equal(report.temporary_removed, true);
  assert.deepEqual(
    readdirSync(media).sort(),
    before,
    "the drill leaves no -shm/-wal beside the live database",
  );
});

test("a corrupt backup is BACKUP_INTEGRITY_FAILED, not a crash, and leaves no temp", () => {
  const db = join(dir, "corrupt-source.sqlite");
  const backup = join(dir, "corrupt.bak");
  seed(db);
  writeFileSync(backup, "this is not a sqlite database");
  const before = drillTemps();

  assert.throws(() => restoreDrill({ db, backup }), drillError("BACKUP_INTEGRITY_FAILED"));
  assert.deepEqual(drillTemps(), before, "no temporary directory survives a refusal");
});

test("a backup sealed under another key is ENC_KEY_MISMATCH and the temp is removed", () => {
  const db = join(dir, "encrypted.sqlite");
  const backup = join(dir, "encrypted.bak");
  const key1 = randomBytes(32);
  const key2 = randomBytes(32);
  seed(db, key1);
  backupOf(db, backup);
  const before = drillTemps();

  assert.throws(
    () => restoreDrill({ db, backup, kek: key2 }),
    drillError("ENC_KEY_MISMATCH"),
  );
  assert.deepEqual(drillTemps(), before, "the failed drill still removes its copy");

  const report = restoreDrill({ db, backup, kek: key1 });
  assert.equal(report.representative?.found, true);
  assert.equal(report.temporary_removed, true);
});

test("a backup from a newer schema and a missing file have typed refusals", () => {
  const db = join(dir, "future-source.sqlite");
  const backup = join(dir, "future.bak");
  seed(db);
  copyFileSync(db, backup);
  const future = new DatabaseSync(backup);
  try {
    future.exec(`PRAGMA user_version = ${String(SCHEMA_VERSION + 3)};`);
  } finally {
    future.close();
  }
  assert.throws(() => restoreDrill({ db, backup }), drillError("BACKUP_SCHEMA_TOO_NEW"));

  assert.throws(
    () => restoreDrill({ db, backup: join(dir, "absent.bak") }),
    drillError("BACKUP_NOT_FOUND"),
  );
});
