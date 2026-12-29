import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import type { Idea } from "@latent/core";
import { OwnerScopeError, Store } from "../src/index.js";

/**
 * `#203` AC3: a follow-up is recorded with a due date and surfaces when the
 * clock passes it. The clock is passed in, not read from the wall, so the test
 * does not sleep for 30 days and the 30/90-day boundaries are exact.
 *
 * `#776`: a follow-up is a child of an idea, so both the write and the due list
 * use the idea's owner. A missing or foreign parent is refused before any row
 * exists, and one owner's due list never contains another owner's reminders.
 */

const DAY = 24 * 60 * 60 * 1000;
const LOCAL = "local";
const ALICE = "alice";
const BOB = "bob";

function idea(id: string): Idea {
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
    schema_version: "1.0.0",
  };
}

function seedIdea(store: Store, id: string, ownerId = LOCAL): string {
  store.putIdea(idea(id), ownerId);
  return id;
}

function isOwnerError(code: "OWNER_REQUIRED" | "OWNER_MISMATCH") {
  return (error: unknown): boolean =>
    error instanceof OwnerScopeError && error.code === code;
}

test("a follow-up is not due before its due date and is due on it (#203 AC3)", () => {
  const store = new Store(":memory:");
  const ideaId = seedIdea(store, "idea_arsenic01");
  const recordedAt = new Date("2026-01-01T00:00:00.000Z");
  store.recordFollowUp({
    ownerId: LOCAL,
    id: "fu_30",
    idea_id: ideaId,
    due_at: new Date(recordedAt.getTime() + 30 * DAY).toISOString(),
    note: "check the sensor cost with a supplier",
    at: recordedAt,
  });

  assert.deepEqual(store.dueFollowUps(LOCAL, new Date(recordedAt.getTime() + 29 * DAY)), []);
  const due = store.dueFollowUps(LOCAL, new Date(recordedAt.getTime() + 30 * DAY));
  assert.equal(due.length, 1);
  assert.equal(due[0]?.id, "fu_30");
  assert.equal(due[0]?.note, "check the sensor cost with a supplier");
  store.close();
});

test("due follow-ups are returned oldest first, across ideas (#203 AC3)", () => {
  const store = new Store(":memory:");
  const at = new Date("2026-01-01T00:00:00.000Z");
  seedIdea(store, "idea_late0001");
  seedIdea(store, "idea_early001");
  store.recordFollowUp({
    ownerId: LOCAL,
    id: "fu_late",
    idea_id: "idea_late0001",
    due_at: "2026-04-01T00:00:00.000Z",
    note: "90 days",
    at,
  });
  store.recordFollowUp({
    ownerId: LOCAL,
    id: "fu_early",
    idea_id: "idea_early001",
    due_at: "2026-01-31T00:00:00.000Z",
    note: "30 days",
    at,
  });

  assert.deepEqual(
    store.dueFollowUps(LOCAL, new Date("2026-04-02T00:00:00.000Z")).map((entry) => entry.id),
    ["fu_early", "fu_late"],
  );
  // A follow-up that is not due never appears, even when the clock moves past another one.
  assert.deepEqual(
    store.dueFollowUps(LOCAL, new Date("2026-02-01T00:00:00.000Z")).map((entry) => entry.id),
    ["fu_early"],
  );
  store.close();
});

test("a recorded follow-up survives a reopen (#203 AC3)", () => {
  const dir = mkdtempSync(join(tmpdir(), "latent-followups-"));
  const path = join(dir, "latent.sqlite");
  try {
    const first = new Store(path);
    seedIdea(first, "idea_arsenic01");
    first.recordFollowUp({
      ownerId: LOCAL,
      id: "fu_1",
      idea_id: "idea_arsenic01",
      due_at: "2026-05-01T00:00:00.000Z",
      note: "revisit the assumption ledger",
      at: new Date("2026-02-01T00:00:00.000Z"),
    });
    first.close();

    const second = new Store(path);
    const due = second.dueFollowUps(LOCAL, new Date("2026-05-01T00:00:00.000Z"));
    assert.deepEqual(due.map((entry) => entry.id), ["fu_1"]);
    assert.equal(due[0]?.idea_id, "idea_arsenic01");
    assert.equal(due[0]?.recorded_at, "2026-02-01T00:00:00.000Z");
    second.close();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a database at the version before this table gains it on reopen (#203 AC3)", () => {
  // The released-before-this-commit version: suggestions was last (11 -> 12),
  // so an upgrade starts at 12. Follow-ups are appended after it; inserting the
  // DDL anywhere at or before 12 would leave the table missing here.
  const dir = mkdtempSync(join(tmpdir(), "latent-followups-upgrade-"));
  const path = join(dir, "upgrade.sqlite");
  try {
    const fresh = new Store(path);
    fresh.close();
    const raw = new DatabaseSync(path);
    raw.exec("DROP TABLE idea_followups;");
    raw.exec("PRAGMA user_version = 12;");
    raw.close();

    const upgraded = new Store(path);
    assert.deepEqual(upgraded.dueFollowUps(LOCAL, new Date()), []);
    seedIdea(upgraded, "idea_arsenic01");
    upgraded.recordFollowUp({
      ownerId: LOCAL,
      id: "fu_upgrade",
      idea_id: "idea_arsenic01",
      due_at: "2026-06-01T00:00:00.000Z",
      note: "survives the upgrade",
      at: new Date("2026-03-01T00:00:00.000Z"),
    });
    assert.equal(
      upgraded.dueFollowUps(LOCAL, new Date("2026-06-01T00:00:00.000Z"))[0]?.id,
      "fu_upgrade",
    );
    upgraded.close();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("recording the same follow-up twice is one row (#203 finding 3)", () => {
  const store = new Store(":memory:");
  seedIdea(store, "idea_arsenic01");
  const input = {
    ownerId: LOCAL,
    idea_id: "idea_arsenic01",
    due_at: "2026-05-01T00:00:00.000Z",
    note: "revisit the assumption ledger",
  };
  const first = store.recordFollowUp({ ...input, id: "fu_first", at: new Date("2026-02-01T00:00:00.000Z") });
  const second = store.recordFollowUp({ ...input, id: "fu_second", at: new Date("2026-02-02T00:00:00.000Z") });
  assert.equal(second.id, "fu_first");
  assert.equal(second.recorded_at, first.recorded_at);
  assert.equal(store.dueFollowUps(LOCAL, new Date("2026-05-01T00:00:00.000Z")).length, 1);
  store.close();
});

test("each owner's due list contains only that owner's ideas (#776)", () => {
  const store = new Store(":memory:");
  const at = new Date("2026-01-01T00:00:00.000Z");
  seedIdea(store, "idea_alice0001", ALICE);
  seedIdea(store, "idea_bob00001", BOB);
  store.recordFollowUp({
    ownerId: ALICE,
    id: "fu_alice_late",
    idea_id: "idea_alice0001",
    due_at: "2026-04-01T00:00:00.000Z",
    note: "alice late",
    at,
  });
  store.recordFollowUp({
    ownerId: ALICE,
    id: "fu_alice_early",
    idea_id: "idea_alice0001",
    due_at: "2026-01-31T00:00:00.000Z",
    note: "alice early",
    at,
  });
  store.recordFollowUp({
    ownerId: BOB,
    id: "fu_bob",
    idea_id: "idea_bob00001",
    due_at: "2026-02-01T00:00:00.000Z",
    note: "bob",
    at,
  });

  assert.deepEqual(
    store.dueFollowUps(ALICE, new Date("2026-04-02T00:00:00.000Z")).map((entry) => entry.id),
    ["fu_alice_early", "fu_alice_late"],
  );
  assert.deepEqual(
    store.dueFollowUps(BOB, new Date("2026-04-02T00:00:00.000Z")).map((entry) => entry.id),
    ["fu_bob"],
  );
  assert.deepEqual(
    store.dueFollowUps(ALICE, new Date("2026-02-01T00:00:00.000Z")).map((entry) => entry.id),
    ["fu_alice_early"],
  );
  store.close();
});

test("a follow-up write requires an owner and an idea that owner owns (#776)", () => {
  const store = new Store(":memory:");
  const due = new Date("2026-06-01T00:00:00.000Z");
  const input = {
    idea_id: "idea_bob00001",
    due_at: due.toISOString(),
    note: "x",
  };
  seedIdea(store, "idea_bob00001", BOB);

  assert.throws(
    () => store.recordFollowUp({ ...input, id: "fu_no_owner", ownerId: "" }),
    isOwnerError("OWNER_REQUIRED"),
  );
  assert.throws(
    () => store.recordFollowUp({ ...input, id: "fu_foreign", ownerId: ALICE }),
    isOwnerError("OWNER_MISMATCH"),
  );

  // A missing parent is refused before a row exists. Seed that idea afterwards:
  // an orphan row left by the refused write would surface here.
  assert.throws(
    () =>
      store.recordFollowUp({
        ...input,
        id: "fu_missing",
        idea_id: "idea_missing01",
        ownerId: ALICE,
      }),
    isOwnerError("OWNER_MISMATCH"),
  );
  seedIdea(store, "idea_missing01", ALICE);

  assert.deepEqual(store.dueFollowUps(ALICE, due), []);
  assert.deepEqual(store.dueFollowUps(BOB, due), []);
  store.close();
});

test("a due list requires an owner (#776)", () => {
  const store = new Store(":memory:");
  assert.throws(
    () => store.dueFollowUps("", new Date()),
    isOwnerError("OWNER_REQUIRED"),
  );
  assert.throws(
    () => store.dueFollowUps("   ", new Date()),
    isOwnerError("OWNER_REQUIRED"),
  );
  store.close();
});
