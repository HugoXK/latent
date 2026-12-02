import test from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Store } from "../src/index.js";

test("a new database carries the provider columns at schema version 6", () => {
  const store = new Store(":memory:");
  try {
    assert.equal(store.schemaVersion(), 6);
  } finally {
    store.close();
  }
});

test("record stores the provider host and seed, and listModelUsage reads them back", () => {
  const store = new Store(":memory:");
  try {
    store.record({
      job_id: "job_a",
      model: "test-model",
      prompt_tokens: 100,
      completion_tokens: 50,
      cost_cny: 0.15,
      at: "2026-12-02T10:00:00.000Z",
      outcome: "accepted",
      provider_host: "api.example.test",
      seed: 4242,
    });
    const rows = store.listModelUsage({ jobId: "job_a" });
    assert.equal(rows.length, 1);
    assert.equal(rows[0]?.provider_host, "api.example.test");
    assert.equal(rows[0]?.seed, 4242);
    assert.equal(rows[0]?.model, "test-model");
    assert.equal(rows[0]?.outcome, "accepted");
  } finally {
    store.close();
  }
});

test("a record without an identity reads unknown and null, not a guessed host", () => {
  const store = new Store(":memory:");
  try {
    store.record({
      job_id: "job_b",
      model: "test-model",
      prompt_tokens: 1,
      completion_tokens: 1,
      cost_cny: 0,
      at: "2026-12-02T10:00:00.000Z",
      outcome: "rejected",
    });
    const rows = store.listModelUsage();
    assert.equal(rows.length, 1);
    assert.equal(rows[0]?.provider_host, "unknown");
    assert.equal(rows[0]?.seed, null);
  } finally {
    store.close();
  }
});

test("a v4 database is backfilled as unknown rather than given a made-up identity", () => {
  const dir = mkdtempSync(join(tmpdir(), "latent-usage-identity-"));
  const path = join(dir, "v4.sqlite");
  try {
    const first = new Store(path);
    first.record({
      job_id: "job_old",
      model: "test-model",
      prompt_tokens: 10,
      completion_tokens: 5,
      cost_cny: 0.02,
      at: "2026-12-01T10:00:00.000Z",
      outcome: "accepted",
    });
    first.close();

    // Rewind to the shape a v4 build left behind: no provider columns.
    const raw = new DatabaseSync(path);
    raw.exec("ALTER TABLE model_usage DROP COLUMN provider_host");
    raw.exec("ALTER TABLE model_usage DROP COLUMN seed");
    raw.exec("PRAGMA user_version = 4");
    raw.close();

    const upgraded = new Store(path);
    try {
      assert.equal(upgraded.schemaVersion(), 6);
      const rows = upgraded.listModelUsage({ jobId: "job_old" });
      assert.equal(rows.length, 1);
      assert.equal(rows[0]?.provider_host, "unknown");
      assert.equal(rows[0]?.seed, null);
      assert.equal(rows[0]?.prompt_tokens, 10, "the priced columns survived");
    } finally {
      upgraded.close();
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("listModelUsage filters by UTC day and orders oldest first", () => {
  const store = new Store(":memory:");
  try {
    const rows = [
      ["job_1", "2026-12-02T09:00:00.000Z"],
      ["job_1", "2026-12-01T09:00:00.000Z"],
      ["job_2", "2026-12-02T11:00:00.000Z"],
    ] as const;
    for (const [job, at] of rows) {
      store.record({
        job_id: job,
        model: "test-model",
        prompt_tokens: 1,
        completion_tokens: 1,
        cost_cny: 0,
        at,
        outcome: "accepted",
      });
    }
    const day = store.listModelUsage({ day: "2026-12-02" });
    assert.deepEqual(
      day.map((row) => row.at),
      ["2026-12-02T09:00:00.000Z", "2026-12-02T11:00:00.000Z"],
    );
  } finally {
    store.close();
  }
});
