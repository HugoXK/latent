import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { OWNER_MIGRATION_VERSION, SCHEMA_VERSION, OwnerScopeError, Store } from "../src/index.js";
import type { Fragment, Idea, Outcome } from "@latent/core";

/**
 * `#165` AC1–AC4 — a tenant column on every table that carries someone's
 * content, backfilled to the one owner a pre-#164 install could have had; every
 * reader and writer then answers for one owner only, and a missing owner is an
 * error rather than the "everyone" default.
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
    legacy.exec(`PRAGMA user_version = ${String(OWNER_MIGRATION_VERSION)};`);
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

const ALICE = "alice";
const BOB = "bob";

function fragment(id: string, content: string): Fragment {
  return {
    id,
    captured_at: "2026-12-06T00:00:00.000Z",
    kind: "text",
    content,
    privacy: "private",
    schema_version: "1.0.0",
  };
}

function idea(id: string, fragmentIds: string[]): Idea {
  return {
    id,
    version: 1,
    title: `idea ${id}`,
    one_liner: `one liner ${id}`,
    status: "developed",
    hypotheses: [
      {
        id: `hyp_${id}`,
        variant: "conservative",
        statement: "s",
        confidence: 0.4,
        confidence_basis: "C",
      },
    ],
    assumptions: [],
    claims: [],
    fragment_ids: fragmentIds,
    schema_version: "1.0.0",
  };
}

function outcome(id: string, ideaId: string): Outcome {
  return {
    id,
    idea_id: ideaId,
    decision: "tested",
    decided_at: "2026-12-06T00:00:00.000Z",
    notes: `notes for ${id}`,
    schema_version: "1.0.0",
  };
}

function isOwnerError(code: "OWNER_REQUIRED" | "OWNER_MISMATCH") {
  return (error: unknown): boolean =>
    error instanceof OwnerScopeError && error.code === code;
}

test("AC2 — a getter takes (id, owner): another owner sees null, no owner is an error", () => {
  const store = new Store(join(dir, "getters.sqlite"));
  try {
    const mine = fragment("frg_owner0001", "alice private text");
    store.putFragment(mine, ALICE);

    assert.deepEqual(store.getFragment(mine.id, ALICE), mine);
    assert.equal(store.getFragment(mine.id, BOB), null);

    assert.throws(
      // @ts-expect-error — a caller that forgets the owner must fail, not read everything.
      () => store.getFragment(mine.id),
      isOwnerError("OWNER_REQUIRED"),
    );

    // A write cannot move a row from one owner to another.
    assert.throws(
      () => store.putFragment({ ...mine, content: "bob trying to overwrite alice" }, BOB),
      isOwnerError("OWNER_MISMATCH"),
    );
    assert.equal(store.getFragment(mine.id, ALICE)?.content, "alice private text");
  } finally {
    store.close();
  }
});

test("AC3 — list, search and counts answer for one owner only", () => {
  const store = new Store(join(dir, "lists.sqlite"));
  try {
    store.putFragment(fragment("frg_alice00001", "shared keyword alice"), ALICE);
    store.putFragment(fragment("frg_bob0000001", "shared keyword bob"), BOB);
    store.putIdea(idea("idea_alice0001", ["frg_alice00001"]), ALICE);
    store.putIdea(idea("idea_bob000001", ["frg_bob0000001"]), BOB);

    assert.deepEqual(
      store.listFragments(ALICE).map((row) => row.id),
      ["frg_alice00001"],
    );
    assert.deepEqual(
      store.listFragments(BOB).map((row) => row.id),
      ["frg_bob0000001"],
    );
    assert.deepEqual(
      store.listIdeas(ALICE).map((row) => row.id),
      ["idea_alice0001"],
    );

    assert.deepEqual(
      store.searchMemory("shared keyword", ALICE).map((hit) => hit.id),
      ["frg_alice00001"],
    );
    assert.deepEqual(
      store.searchMemory("shared keyword", BOB).map((hit) => hit.id),
      ["frg_bob0000001"],
    );

    assert.equal(store.counts(ALICE).fragments, 1);
    assert.equal(store.counts(ALICE).ideas, 1);
    assert.equal(store.counts(BOB).fragments, 1);
    assert.throws(
      // @ts-expect-error — an unscoped count would leak the other tenant's size.
      () => store.counts(),
      isOwnerError("OWNER_REQUIRED"),
    );
  } finally {
    store.close();
  }
});

test("AC4 — a cross-owner delete deletes nothing and leaves the row readable", () => {
  const store = new Store(join(dir, "delete.sqlite"));
  try {
    const mine = fragment("frg_owner0002", "keep me");
    store.putFragment(mine, ALICE);

    assert.deepEqual(store.deleteFragment(mine.id, BOB), {
      deleted: false,
      reason: "not_found",
      orphanedIdeas: [],
    });
    assert.deepEqual(store.getFragment(mine.id, ALICE), mine);

    assert.equal(store.deleteFragment(mine.id, ALICE).deleted, true);
    assert.equal(store.getFragment(mine.id, ALICE), null);
  } finally {
    store.close();
  }
});

test("outcomes are tenant rows too: `listOutcomes` no longer returns every owner", () => {
  const store = new Store(join(dir, "outcomes.sqlite"));
  try {
    const aliceIdea = "idea_alice0002";
    const bobIdea = "idea_bob000002";
    store.putOutcome(outcome("out_alice00001", aliceIdea), ALICE);
    store.putOutcome(outcome("out_bob0000001", bobIdea), BOB);

    assert.deepEqual(store.listOutcomes(ALICE).map((row) => row.id), ["out_alice00001"]);
    assert.deepEqual(store.listOutcomes(BOB).map((row) => row.id), ["out_bob0000001"]);

    assert.equal(store.getOutcome("out_alice00001", BOB), null);
    assert.deepEqual(store.readOutcomes(aliceIdea, BOB), []);
    assert.deepEqual(
      store.readOutcomes(aliceIdea, ALICE).map((row) => row.id),
      ["out_alice00001"],
    );

    assert.throws(
      // @ts-expect-error — `listOutcomes()` had no owner and returned every row.
      () => store.listOutcomes(),
      isOwnerError("OWNER_REQUIRED"),
    );
  } finally {
    store.close();
  }
});

test("getBriefByIdea answers another owner with null instead of throwing", () => {
  const store = new Store(join(dir, "brief-owner.sqlite"));
  try {
    const aliceIdea = idea("idea_brief00001", []);
    store.putIdea(aliceIdea, ALICE);
    // The getter used to call the write-side owner assertion, so a cross-owner
    // read threw OWNER_MISMATCH while every other getter answered null.
    assert.equal(store.getBriefByIdea(aliceIdea.id, BOB), null);
    assert.equal(store.getBriefByIdea(aliceIdea.id, ALICE), null);
  } finally {
    store.close();
  }
});

test("audit purge takes an owner and cannot delete another owner's events", () => {
  const store = new Store(join(dir, "purge-owner.sqlite"));
  try {
    const old = new Date(Date.now() - 400 * 24 * 60 * 60 * 1000).toISOString();
    const alice = store.appendEvent("fragment.captured", "frg_alice", ALICE, { secret: "a" }, old);
    const bob = store.appendEvent("fragment.captured", "frg_bob", BOB, { secret: "b" }, old);

    const report = store.purgeAuditEvents(ALICE, { windowDays: 90 });
    assert.equal(report.deleted, 1, "the purge deleted more than the owner's event");
    assert.equal(store.listEvents(ALICE).some((event) => event.id === alice), false);
    assert.deepEqual(
      store.listEvents(BOB).map((event) => event.id),
      [bob],
      "another owner's audit event was deleted",
    );

    assert.throws(
      // A purge without an owner used to delete every tenant.
      () => store.purgeAuditEvents(undefined as unknown as string, { windowDays: 90 }),
      isOwnerError("OWNER_REQUIRED"),
    );
    assert.throws(
      // The read half must refuse an ownerless selection too.
      () => store.listPurgeable(undefined as unknown as string, { before: old }),
      isOwnerError("OWNER_REQUIRED"),
    );
  } finally {
    store.close();
  }
});
