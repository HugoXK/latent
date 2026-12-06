import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { SCHEMA_VERSION, Store } from "../src/index.js";

/**
 * `#165` AC1 — a tenant column on every table that carries someone's content,
 * backfilled to the one owner a pre-#164 install could have had.
 *
 * The red half is the column's absence: before this migration `fragments`,
 * `ideas`, `claims`, `gates`, `briefs`, `constraint_states`, `events` and
 * `snapshots` had no owner at all, so "which tenant is this" had no answer.
 */

const TENANT_TABLES = [
  "fragments",
  "ideas",
  "claims",
  "gates",
  "briefs",
  "constraint_states",
  "events",
  "snapshots",
] as const;

const dir = mkdtempSync(join(tmpdir(), "latent-owner-"));
test.after(() => {
  rmSync(dir, { recursive: true, force: true });
});

function columns(path: string, table: string): Array<{ name: string; notnull: number; dflt_value: string | null }> {
  const db = new DatabaseSync(path);
  try {
    return db.prepare(`PRAGMA table_info(${table})`).all() as Array<{
      name: string;
      notnull: number;
      dflt_value: string | null;
    }>;
  } finally {
    db.close();
  }
}

test("every tenant table carries a not-null owner column", () => {
  const path = join(dir, "columns.sqlite");
  new Store(path).close();
  for (const table of TENANT_TABLES) {
    const owner = columns(path, table).find((column) => column.name === "owner_id");
    assert.notEqual(owner, undefined, `${table} has no owner_id`);
    assert.equal(owner?.notnull, 1, `${table}.owner_id must not be null`);
    assert.match(String(owner?.dflt_value), /^'local'$/, `${table}.owner_id default`);
  }
});

test("a row that predates the migration is owned by local, not by nobody", () => {
  const path = join(dir, "legacy.sqlite");
  new Store(path).close();

  // Rewind the database to the shape before this migration: the column and its
  // index did not exist, and `user_version` said so. `DROP COLUMN` is how a
  // pre-migration file looks from the other side; it is the only way to write
  // the row this test is about without a second schema literal to keep in sync.
  const legacy = new DatabaseSync(path);
  try {
    // Every table this migration touches goes back to its pre-migration shape,
    // not just `fragments`: the runner replays the whole migration from
    // `user_version`, and a half-rewound file is not a shape that ever shipped.
    for (const table of TENANT_TABLES) {
      legacy.exec(`DROP INDEX IF EXISTS idx_${table}_owner;`);
      legacy.exec(`ALTER TABLE ${table} DROP COLUMN owner_id;`);
    }
    legacy
      .prepare("INSERT INTO fragments (id, captured_at, data) VALUES (?, ?, ?)")
      .run(
        "frag_legacy",
        "2026-01-01T00:00:00.000Z",
        JSON.stringify({
          schema_version: "1.0.0",
          id: "frag_legacy",
          captured_at: "2026-01-01T00:00:00.000Z",
          content: "a fragment written before anyone had an owner",
          privacy: "private",
        }),
      );
    legacy.exec(`PRAGMA user_version = ${String(SCHEMA_VERSION - 1)};`);
  } finally {
    legacy.close();
  }

  const migrated = new Store(path);
  migrated.close();

  const db = new DatabaseSync(path);
  try {
    const row = db
      .prepare("SELECT owner_id FROM fragments WHERE id = ?")
      .get("frag_legacy") as { owner_id?: string } | undefined;
    assert.equal(row?.owner_id, "local");
    const version = db.prepare("PRAGMA user_version").get() as { user_version: number };
    assert.equal(Number(version.user_version), SCHEMA_VERSION);
  } finally {
    db.close();
  }
});

test("reopening an owner-scoped database does not run the migration twice", () => {
  const path = join(dir, "reopen.sqlite");
  new Store(path).close();
  const once = columns(path, "fragments").map((column) => column.name);
  new Store(path).close();
  const twice = columns(path, "fragments").map((column) => column.name);
  assert.deepEqual(twice, once);
  assert.equal(twice.filter((name) => name === "owner_id").length, 1);
});
