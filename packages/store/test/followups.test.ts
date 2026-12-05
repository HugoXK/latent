import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { Store } from "../src/index.js";

/**
 * `#203` AC3: a follow-up is recorded with a due date and surfaces when the
 * clock passes it. The clock is passed in, not read from the wall, so the test
 * does not sleep for 30 days and the 30/90-day boundaries are exact.
 */

const DAY = 24 * 60 * 60 * 1000;

test("a follow-up is not due before its due date and is due on it (#203 AC3)", () => {
  const store = new Store(":memory:");
  const recordedAt = new Date("2026-01-01T00:00:00.000Z");
  store.recordFollowUp({
    id: "fu_30",
    idea_id: "idea_arsenic",
    due_at: new Date(recordedAt.getTime() + 30 * DAY).toISOString(),
    note: "check the sensor cost with a supplier",
    at: recordedAt,
  });

  assert.deepEqual(store.dueFollowUps(new Date(recordedAt.getTime() + 29 * DAY)), []);
  const due = store.dueFollowUps(new Date(recordedAt.getTime() + 30 * DAY));
  assert.equal(due.length, 1);
  assert.equal(due[0]?.id, "fu_30");
  assert.equal(due[0]?.note, "check the sensor cost with a supplier");
  store.close();
});

test("due follow-ups are returned oldest first, across ideas (#203 AC3)", () => {
  const store = new Store(":memory:");
  const at = new Date("2026-01-01T00:00:00.000Z");
  store.recordFollowUp({ id: "fu_late", idea_id: "a", due_at: "2026-04-01T00:00:00.000Z", note: "90 days", at });
  store.recordFollowUp({ id: "fu_early", idea_id: "b", due_at: "2026-01-31T00:00:00.000Z", note: "30 days", at });

  assert.deepEqual(
    store.dueFollowUps(new Date("2026-04-02T00:00:00.000Z")).map((entry) => entry.id),
    ["fu_early", "fu_late"],
  );
  // A follow-up that is not due never appears, even when the clock moves past another one.
  assert.deepEqual(
    store.dueFollowUps(new Date("2026-02-01T00:00:00.000Z")).map((entry) => entry.id),
    ["fu_early"],
  );
  store.close();
});

test("a recorded follow-up survives a reopen (#203 AC3)", () => {
  const dir = mkdtempSync(join(tmpdir(), "latent-followups-"));
  const path = join(dir, "latent.sqlite");
  try {
    const first = new Store(path);
    first.recordFollowUp({
      id: "fu_1",
      idea_id: "idea_arsenic",
      due_at: "2026-05-01T00:00:00.000Z",
      note: "revisit the assumption ledger",
      at: new Date("2026-02-01T00:00:00.000Z"),
    });
    first.close();

    const second = new Store(path);
    const due = second.dueFollowUps(new Date("2026-05-01T00:00:00.000Z"));
    assert.deepEqual(due.map((entry) => entry.id), ["fu_1"]);
    assert.equal(due[0]?.idea_id, "idea_arsenic");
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
    assert.deepEqual(upgraded.dueFollowUps(new Date()), []);
    upgraded.recordFollowUp({
      id: "fu_upgrade",
      idea_id: "idea_arsenic",
      due_at: "2026-06-01T00:00:00.000Z",
      note: "survives the upgrade",
      at: new Date("2026-03-01T00:00:00.000Z"),
    });
    assert.equal(upgraded.dueFollowUps(new Date("2026-06-01T00:00:00.000Z"))[0]?.id, "fu_upgrade");
    upgraded.close();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("recording the same follow-up twice is one row (#203 finding 3)", () => {
  const store = new Store(":memory:");
  const input = {
    idea_id: "idea_arsenic",
    due_at: "2026-05-01T00:00:00.000Z",
    note: "revisit the assumption ledger",
  };
  const first = store.recordFollowUp({ ...input, id: "fu_first", at: new Date("2026-02-01T00:00:00.000Z") });
  const second = store.recordFollowUp({ ...input, id: "fu_second", at: new Date("2026-02-02T00:00:00.000Z") });
  assert.equal(second.id, "fu_first");
  assert.equal(second.recorded_at, first.recorded_at);
  assert.equal(store.dueFollowUps(new Date("2026-05-01T00:00:00.000Z")).length, 1);
  store.close();
});
