import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { Store } from "../src/index.js";
import type { Idea, Outcome } from "@latent/core";

/**
 * Outcomes are append-only facts (#160): a decision is written once, a
 * correction is a new row that supersedes the old one, and an idea keeps every
 * version it ever had. The store used to upsert both, so v1 of an idea and the
 * outcome it produced could be overwritten by a later write — the history the
 * ledger and the gate audit depend on was silently lost.
 */

const ideaV1: Idea = {
  id: "idea_out00001",
  version: 1,
  title: "an idea",
  one_liner: "o",
  status: "developed",
  hypotheses: [
    {
      id: "hyp_1",
      variant: "conservative",
      statement: "s",
      confidence: 0.4,
      confidence_basis: "C",
    },
  ],
  assumptions: [],
  claims: [],
  schema_version: "1.0.0",
};

const ideaV2: Idea = {
  ...ideaV1,
  version: 2,
  title: "an idea, revised",
  status: "incubating",
};

const ideaV3: Idea = {
  ...ideaV2,
  version: 3,
  title: "an idea, decided",
  status: "verifying",
};

const outcome: Outcome = {
  id: "out_test0001",
  idea_id: "idea_out00001",
  decision: "shipped",
  decided_at: "2026-01-01T00:00:00Z",
  realised_success: true,
  schema_version: "1.0.0",
};

function tempDb(): { dir: string; path: string } {
  const dir = mkdtempSync(join(tmpdir(), "latent-outcomes-"));
  return { dir, path: join(dir, "store.sqlite") };
}

test("a second write with the same outcome id is refused and leaves the first row byte-identical", () => {
  const store = new Store();
  store.putIdea(ideaV1, "local");
  store.putOutcome(outcome, "local");

  assert.throws(
    () =>
      store.putOutcome({
        ...outcome,
        decision: "abandoned",
        decided_at: "2026-02-02T00:00:00Z",
      }, "local"),
    (error: unknown) => {
      assert.equal((error as { code?: string }).code, "STORE_OUTCOME_DUPLICATE");
      return true;
    },
  );

  const rows = store.readOutcomes(outcome.idea_id, "local");
  assert.equal(rows.length, 1);
  assert.deepEqual(rows[0], outcome, "the stored outcome is not rewritten");
  store.close();
});

test("a correction is a new row that supersedes the old one, and both stay readable in decided_at order", () => {
  const store = new Store();
  store.putIdea(ideaV1, "local");
  store.putOutcome(outcome, "local");
  const correction: Outcome = {
    ...outcome,
    id: "out_test0002",
    decision: "abandoned",
    decided_at: "2026-03-01T00:00:00Z",
    supersedes: outcome.id,
  };
  store.putOutcome(correction, "local");

  const rows = store.readOutcomes(outcome.idea_id, "local");
  assert.deepEqual(
    rows.map((row) => row.id),
    [outcome.id, correction.id],
    "ascending decided_at, both rows present",
  );
  assert.deepEqual(rows[0], outcome, "the superseded row is untouched");
  assert.equal(rows[1]?.supersedes, outcome.id);
  assert.deepEqual(store.getOutcome(outcome.id, "local"), outcome);
  assert.deepEqual(store.getOutcome(correction.id, "local"), correction);
  store.close();
});

test("listOutcomes reads every idea in (idea_id, decided_at) order, not insert order", () => {
  const store = new Store();
  const second: Idea = { ...ideaV1, id: "idea_other0002" };
  store.putIdea(ideaV1, "local");
  store.putIdea(second, "local");

  // Insertion order is deliberately the reverse of the documented order: a
  // query that forgot the ORDER BY would still look plausible on one idea.
  const late: Outcome = {
    ...outcome,
    id: "out_test0010",
    idea_id: second.id,
    decided_at: "2026-04-01T00:00:00Z",
  };
  const early: Outcome = {
    ...outcome,
    id: "out_test0002",
    decided_at: "2026-02-01T00:00:00Z",
  };
  const middle: Outcome = {
    ...outcome,
    id: "out_test0011",
    idea_id: second.id,
    decided_at: "2026-03-01T00:00:00Z",
  };
  store.putOutcome(late, "local");
  store.putOutcome(early, "local");
  store.putOutcome(middle, "local");

  assert.deepEqual(
    store.listOutcomes("local").map((row) => row.id),
    [middle.id, late.id, early.id],
  );
  assert.throws(
    () => store.putOutcome({ ...early, decision: "abandoned" }, "local"),
    (error: unknown) => {
      assert.equal((error as { code?: string }).code, "STORE_OUTCOME_DUPLICATE");
      return true;
    },
  );
  store.close();
});

test("putIdea keeps every version: v1 stays readable after v2, and a version cannot be rewritten", () => {
  const store = new Store();
  store.putIdea(ideaV1, "local");
  store.putIdea(ideaV2, "local");

  assert.deepEqual(store.getIdeaVersion(ideaV1.id, 1, "local"), ideaV1);
  assert.deepEqual(store.getIdeaVersion(ideaV1.id, 2, "local"), ideaV2);
  assert.deepEqual(store.getIdea(ideaV1.id, "local"), ideaV2, "head is still v2");

  const rewrite: Idea = { ...ideaV1, title: "rewritten from the future" };
  assert.throws(
    () => store.putIdea(rewrite, "local"),
    (error: unknown) => {
      assert.equal(
        (error as { code?: string }).code,
        "STORE_IDEA_VERSION_IMMUTABLE",
      );
      return true;
    },
  );
  assert.deepEqual(
    store.getIdeaVersion(ideaV1.id, 1, "local"),
    ideaV1,
    "the refused rewrite did not touch v1",
  );
  assert.equal(store.getIdeaVersion(ideaV1.id, 9, "local"), null);
  store.close();
});

test("a version the store never recorded cannot rewind the head", () => {
  // The shape a migrated v7 database arrives in: the backfill wrote exactly one
  // row per idea, the head version it still had. v1 and v2 were never recorded,
  // so `putIdea(v2)` has no version row to compare against.
  const store = new Store();
  store.putIdea(ideaV3, "local");
  assert.equal(store.getIdea(ideaV3.id, "local")?.version, 3);
  assert.deepEqual(
    store.listIdeaVersions(ideaV3.id, "local").map((version) => version.version),
    [3],
    "only the backfilled head was recorded",
  );

  assert.throws(
    () => store.putIdea(ideaV2, "local"),
    (error: unknown) => {
      assert.equal(
        (error as { code?: string }).code,
        "STORE_IDEA_VERSION_IMMUTABLE",
      );
      return true;
    },
    "a replay of v2 against a v3 head is refused instead of silently rewinding",
  );
  assert.equal(store.getIdea(ideaV3.id, "local")?.version, 3, "the head did not rewind");
  assert.deepEqual(store.getIdea(ideaV3.id, "local"), ideaV3);
  assert.deepEqual(
    store.listIdeaVersions(ideaV3.id, "local").map((version) => version.version),
    [3],
    "no v2 row was inserted",
  );
  store.close();
});

test("the head may be rewritten at its own version, history stays byte-identical", () => {
  const store = new Store();
  store.putIdea(ideaV1, "local");

  // The brief compiler attaches `brief_ref` to the version it just transitioned
  // to, without bumping it (application.ts:608-611). That write is allowed and
  // replaces the head row in place.
  const briefed: Idea = { ...ideaV1, brief_ref: "brief_out00001" };
  store.putIdea(briefed, "local");
  assert.deepEqual(store.getIdea(ideaV1.id, "local"), briefed);
  assert.deepEqual(
    store.getIdeaVersion(ideaV1.id, 1, "local"),
    briefed,
    "the head version row was replaced in place",
  );

  store.putIdea(ideaV2, "local");
  store.putIdea(ideaV3, "local");
  assert.deepEqual(
    store.getIdeaVersion(ideaV1.id, 1, "local"),
    briefed,
    "v1 keeps the bytes it had when it stopped being the head",
  );
  assert.deepEqual(store.getIdeaVersion(ideaV1.id, 2, "local"), ideaV2);
  assert.deepEqual(store.getIdea(ideaV1.id, "local"), ideaV3);

  assert.throws(
    () => store.putIdea({ ...ideaV2, title: "rewritten after v3" }, "local"),
    (error: unknown) => {
      assert.equal(
        (error as { code?: string }).code,
        "STORE_IDEA_VERSION_IMMUTABLE",
      );
      return true;
    },
  );
  assert.deepEqual(store.getIdeaVersion(ideaV1.id, 2, "local"), ideaV2);
  store.close();
});

test("reopening a v7 database rolls forward, backfills one version row per idea, and is idempotent", () => {
  const { dir, path } = tempDb();
  let before = 0;
  let ideasBefore = 0;
  try {
    // A database as the previous code shipped it: version 7, two idea rows, no
    // idea_versions table and no outcome table. The migration must keep them.
    const seeded = new Store(path);
    seeded.putIdea(ideaV1, "local");
    seeded.putIdea({ ...ideaV2, id: "idea_out00002" }, "local");
    ideasBefore = seeded.listIdeas("local").length;
    seeded.close();

    const raw = new DatabaseSync(path);
    raw.exec("DROP TABLE idea_versions;");
    raw.exec("DROP TABLE outcomes;");
    raw.exec("PRAGMA user_version = 7;");
    raw.close();

    before = 7;

    const migrated = new Store(path);
    assert.ok(
      migrated.schemaVersion() > before,
      `schema version moved forward past ${before}`,
    );
    for (const idea of migrated.listIdeas("local")) {
      assert.deepEqual(
        migrated.getIdeaVersion(idea.id, idea.version, "local"),
        idea,
        "the backfilled version is the row that was already there",
      );
    }
    const versions = migrated.listIdeaVersions(ideaV1.id, "local");
    assert.equal(versions.length, 1, "exactly one version row per legacy idea");
    assert.equal(versions[0]?.version, 1, "the legacy row's own version number");
    assert.equal(migrated.listIdeaVersions(ideaV1.id, "local").length, 1);
    const migratedVersion = migrated.schemaVersion();
    migrated.close();

    const reopened = new Store(path);
    assert.equal(
      reopened.schemaVersion(),
      migratedVersion,
      "a second open does not re-run the migration",
    );
    assert.equal(reopened.listIdeaVersions(ideaV1.id, "local").length, 1, "no duplicate backfill");
    assert.equal(reopened.listIdeas("local").length, ideasBefore, "no idea was dropped");
    reopened.close();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("two store instances racing the same outcome id leave exactly one row and no SQLITE_BUSY", () => {
  const { dir, path } = tempDb();
  try {
    const first = new Store(path);
    const second = new Store(path);
    first.putIdea(ideaV1, "local");

    let failures = 0;
    let duplicates = 0;
    const attempts = [first, second].map((store) => () => {
      try {
        store.putOutcome(outcome, "local");
      } catch (error) {
        const code = (error as { code?: string }).code;
        if (code === "STORE_OUTCOME_DUPLICATE") duplicates += 1;
        else failures += 1;
      }
    });
    for (const attempt of attempts) attempt();

    assert.equal(failures, 0, "no SQLITE_BUSY or other unclassified error");
    assert.equal(duplicates, 1, "exactly one writer lost the race");
    assert.equal(first.readOutcomes(outcome.idea_id, "local").length, 1);
    first.close();
    second.close();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("an invalid outcome is refused before it reaches the table", () => {
  const store = new Store();
  store.putIdea(ideaV1, "local");
  const { decided_at: _dropped, ...missingDecidedAt } = outcome;
  assert.throws(
    () => store.putOutcome(missingDecidedAt as Outcome, "local"),
    /decided_at|required/i,
  );
  assert.equal(store.readOutcomes(outcome.idea_id, "local").length, 0);
  store.close();
});

test("the raw table holds one row per outcome and no update path rewrites data", () => {
  const { dir, path } = tempDb();
  try {
    const store = new Store(path);
    store.putIdea(ideaV1, "local");
    store.putOutcome(outcome, "local");
    store.close();

    const raw = new DatabaseSync(path);
    const row = raw
      .prepare("SELECT COUNT(*) AS n, MIN(data) AS data FROM outcomes WHERE id = ?")
      .get(outcome.id) as { n: number; data: string };
    assert.equal(row.n, 1);
    assert.deepEqual(JSON.parse(row.data), outcome);
    raw.close();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
