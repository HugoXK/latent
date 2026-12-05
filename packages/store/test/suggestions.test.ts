import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { Store, SCHEMA_VERSION } from "../src/index.js";
import type { SuggestionRecord } from "../src/index.js";

/**
 * #201 AC5's storage half: the `suggestions` table round-trips exactly what the
 * core state machine produced, and an update replaces the decided fields rather
 * than appending a second row for the same suggestion.
 */

function record(overrides: Partial<SuggestionRecord> = {}): SuggestionRecord {
  return {
    id: "sug_1",
    idea_id: "idea_arsenic",
    kind: "hypothesis",
    payload: { title: "Cheaper arsenic sensor", budget: 10 },
    status: "proposed",
    proposed_by: "model_reconstructor",
    decided_by: null,
    decided_at: null,
    edit_diff: null,
    created_at: "2026-12-05T03:00:00.000Z",
    updated_at: "2026-12-05T03:00:00.000Z",
    ...overrides,
  };
}

test("a suggestion round-trips with its payload and diff intact", () => {
  const store = new Store();
  const diff = { budget: { from: 10, to: 12 } };
  store.putSuggestion(record({ edit_diff: diff, updated_at: "2026-12-05T03:05:00.000Z" }));
  const read = store.getSuggestion("sug_1");
  assert.deepEqual(read?.payload, { title: "Cheaper arsenic sensor", budget: 10 });
  assert.deepEqual(read?.edit_diff, diff);
  assert.equal(read?.proposed_by, "model_reconstructor");
  assert.equal(read?.decided_by, null);
  store.close();
});

test("a decision updates the row instead of adding one", () => {
  const store = new Store();
  store.putSuggestion(record());
  store.putSuggestion(
    record({
      status: "accepted",
      decided_by: "user_owner",
      decided_at: "2026-12-05T03:10:00.000Z",
      updated_at: "2026-12-05T03:10:00.000Z",
    }),
  );
  assert.equal(store.listSuggestions().length, 1);
  assert.equal(store.getSuggestion("sug_1")?.status, "accepted");
  assert.equal(store.getSuggestion("sug_1")?.decided_by, "user_owner");
  store.close();
});

test("list is newest first and filters by idea", () => {
  const store = new Store();
  store.putSuggestion(record({ id: "sug_old", created_at: "2026-12-05T03:00:00.000Z" }));
  store.putSuggestion(record({ id: "sug_new", created_at: "2026-12-05T03:30:00.000Z" }));
  store.putSuggestion(
    record({ id: "sug_other", idea_id: "idea_other", created_at: "2026-12-05T04:00:00.000Z" }),
  );
  assert.deepEqual(store.listSuggestions().map((row) => row.id), [
    "sug_other",
    "sug_new",
    "sug_old",
  ]);
  assert.deepEqual(
    store.listSuggestions("idea_arsenic").map((row) => row.id),
    ["sug_new", "sug_old"],
  );
  store.close();
});

test("the table survives a reopen and the migration is idempotent", () => {
  const dir = mkdtempSync(join(tmpdir(), "latent-suggestions-"));
  const path = join(dir, "latent.sqlite");
  try {
    const first = new Store(path);
    // At least the version this table arrived in: a later migration must not
    // fail this test, and a missing one must (#201 appended a migration).
    assert.ok(SCHEMA_VERSION >= 10, `suggestions need schema 10, got ${SCHEMA_VERSION}`);
    first.putSuggestion(record());
    first.close();
    const second = new Store(path);
    assert.equal(second.getSuggestion("sug_1")?.status, "proposed");
    assert.equal(second.getSuggestion("sug_missing"), null);
    second.close();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a database at the previous version gains the suggestions table on reopen (#201 finding 1)", () => {
  // The failure this pins: inserting the migration in the middle of the list
  // gives it a version a real database already recorded, so the reopen below
  // applies the migration that follows it and leaves `suggestions` missing.
  const dir = mkdtempSync(join(tmpdir(), "latent-suggestions-upgrade-"));
  const path = join(dir, "upgrade.sqlite");
  try {
    const fresh = new Store(path);
    fresh.close();

    const raw = new DatabaseSync(path);
    raw.exec("DROP TABLE suggestions;");
    // The literal version main shipped before this branch: history was the last
    // migration (10 -> 11). An upgrade from a released database therefore starts
    // at 11, and only an appended migration is applied from there. Inserting the
    // suggestions DDL anywhere at or before 11 leaves the table missing here.
    raw.exec("PRAGMA user_version = 11;");
    raw.close();

    const upgraded = new Store(path);
    // A read against the missing table throws; against the migrated one it is null.
    assert.equal(upgraded.getSuggestion("sug_upgrade"), null);
    upgraded.putSuggestion({ ...record(), id: "sug_upgrade" });
    assert.equal(upgraded.getSuggestion("sug_upgrade")?.id, "sug_upgrade");
    upgraded.close();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
