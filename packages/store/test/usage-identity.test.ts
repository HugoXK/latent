import test from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { SCHEMA_VERSION, Store } from "../src/index.js";

test("a new database carries the provider columns at schema version 7", () => {
  const store = new Store(":memory:");
  try {
    assert.equal(store.schemaVersion(), SCHEMA_VERSION);
    assert.deepEqual(store.listModelUsage(), []);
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
    // #174's snapshots table is v7; a v4 database never had it.
    raw.exec("DROP TABLE IF EXISTS snapshots");
    raw.exec("PRAGMA user_version = 4");
    raw.close();

    const upgraded = new Store(path);
    try {
      assert.equal(upgraded.schemaVersion(), SCHEMA_VERSION);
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

test("a v5 database gets the provider columns, so its usage writes keep working", () => {
  // The upgrade path that matters: `main` leaves a database at 5, so the
  // provider columns have to be migration 5 -> 6. Registered before the outbox
  // they are index 4, which a v5 database skips — and then every `record()` on
  // that database throws "no column named provider_host".
  const dir = mkdtempSync(join(tmpdir(), "latent-usage-provider-"));
  const path = join(dir, "v5.sqlite");
  try {
    const first = new Store(path);
    first.record({
      job_id: "job_v5",
      model: "test-model",
      prompt_tokens: 10,
      completion_tokens: 5,
      cost_cny: 0.02,
      at: "2026-12-02T10:00:00.000Z",
      outcome: "accepted",
    });
    first.close();

    // Rewind to exactly what a build before #180 leaves behind: the outbox
    // table exists, the provider columns do not, and the version is 5.
    const raw = new DatabaseSync(path);
    raw.exec("ALTER TABLE model_usage DROP COLUMN provider_host");
    raw.exec("ALTER TABLE model_usage DROP COLUMN seed");
    raw.exec("PRAGMA user_version = 5");
    raw.close();

    const upgraded = new Store(path);
    try {
      // 7, not 6: #174's snapshot migration is registered after #180's provider
      // migration, so a v5 database replays both.
      assert.equal(upgraded.schemaVersion(), SCHEMA_VERSION);
      // The write path itself, not only the version number: the adapter calls
      // this for every priced response.
      upgraded.record({
        job_id: "job_v5",
        model: "test-model",
        prompt_tokens: 1,
        completion_tokens: 1,
        cost_cny: 0,
        at: "2026-12-02T11:00:00.000Z",
        outcome: "accepted",
        provider_host: "api.example.test",
        seed: 7,
      });
      const rows = upgraded.listModelUsage({ jobId: "job_v5" });
      assert.equal(rows.length, 2);
      assert.equal(rows[0]?.provider_host, "unknown", "the pre-#180 row is not guessed");
      assert.equal(rows[0]?.seed, null);
      assert.equal(rows[1]?.provider_host, "api.example.test");
      assert.equal(rows[1]?.seed, 7);
    } finally {
      upgraded.close();
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a URL-shaped host and a fractional seed are refused, not stored", () => {
  const store = new Store(":memory:");
  try {
    const base = {
      job_id: "job_bad",
      model: "test-model",
      prompt_tokens: 1,
      completion_tokens: 1,
      cost_cny: 0,
      at: "2026-12-02T10:00:00.000Z",
      outcome: "accepted" as const,
    };
    assert.throws(
      () => store.record({ ...base, provider_host: "https://api.example.test/v1?key=sk-secret" }),
      /provider_host must be a host/,
    );
    assert.throws(
      () => store.record({ ...base, provider_host: "api.example.test/v1" }),
      /provider_host must be a host/,
    );
    assert.throws(() => store.record({ ...base, seed: 1.5 }), /seed must be a whole number/);
    assert.equal(store.listModelUsage().length, 0, "nothing was written for a refused identity");
    // A host with a port is still a host.
    store.record({ ...base, provider_host: "127.0.0.1:11434", seed: 0 });
    assert.equal(store.listModelUsage()[0]?.provider_host, "127.0.0.1:11434");
    assert.equal(store.listModelUsage()[0]?.seed, 0);
  } finally {
    store.close();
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
