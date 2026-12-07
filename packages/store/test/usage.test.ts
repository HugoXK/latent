import test from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { SCHEMA_VERSION, Store } from "../src/index.js";
import type { Fragment } from "@latent/core";

const fragment: Fragment = {
  id: "frg_usage0001",
  captured_at: "2026-12-01T00:00:00Z",
  kind: "text",
  content: "a cheap arsenic biosensor",
  privacy: "team",
};

test("a new database is at schema version 6", () => {
  const store = new Store(":memory:");
  try {
    assert.equal(store.schemaVersion(), SCHEMA_VERSION);
  } finally {
    store.close();
  }
});

test("record appends a usage row and totals aggregate by job and by UTC day", () => {
  const store = new Store(":memory:");
  try {
    store.record({
      job_id: "job_a",
      model: "test-model",
      prompt_tokens: 100,
      completion_tokens: 50,
      cost_cny: 0.15,
      at: "2026-12-01T10:00:00.000Z",
      outcome: "accepted",
    });
    store.record({
      job_id: "job_a",
      model: "test-model",
      prompt_tokens: 10,
      completion_tokens: 0,
      cost_cny: 0.01,
      at: "2026-12-01T11:00:00.000Z",
      outcome: "rejected",
    });
    store.record({
      job_id: "job_b",
      model: "test-model",
      prompt_tokens: 7,
      completion_tokens: 3,
      cost_cny: 0.02,
      at: "2026-12-02T00:30:00.000Z",
      outcome: "truncated",
    });

    assert.deepEqual(store.totals({ jobId: "job_a" }), {
      calls: 2,
      prompt_tokens: 110,
      completion_tokens: 50,
      cost_cny: 0.16,
    });
    assert.deepEqual(store.totals({ day: "2026-12-01" }), {
      calls: 2,
      prompt_tokens: 110,
      completion_tokens: 50,
      cost_cny: 0.16,
    });
    assert.deepEqual(store.totals({ day: "2026-12-02" }), {
      calls: 1,
      prompt_tokens: 7,
      completion_tokens: 3,
      cost_cny: 0.02,
    });
    assert.equal(store.totals().calls, 3);
    assert.equal(store.spent({ day: "2026-12-01" }), 0.16);
    assert.equal(store.spent({ jobId: "missing_job" }), 0);
  } finally {
    store.close();
  }
});

test("a version 2 database migrates to 5 with the usage table and its outcome", () => {
  const dir = mkdtempSync(join(tmpdir(), "latent-usage-"));
  const path = join(dir, "v2.sqlite");
  try {
    const v2 = new Store(path);
    v2.putFragment(fragment, "local");
    v2.close();

    // Rewind to the shape a v2 build left behind: the usage table does not
    // exist yet and user_version is 2.
    const raw = new DatabaseSync(path);
    raw.exec("DROP INDEX IF EXISTS idx_model_usage_job");
    raw.exec("DROP INDEX IF EXISTS idx_model_usage_at");
    raw.exec("DROP TABLE IF EXISTS model_usage");
    raw.exec("PRAGMA user_version = 2");
    raw.close();

    const upgraded = new Store(path);
    try {
      assert.equal(upgraded.schemaVersion(), SCHEMA_VERSION);
      assert.equal(upgraded.getFragment(fragment.id, "local")?.content, fragment.content);
      upgraded.record({
        job_id: "job_a",
        model: "test-model",
        prompt_tokens: 1,
        completion_tokens: 1,
        cost_cny: 0.1,
        outcome: "accepted",
        at: "2026-12-01T10:00:00.000Z",
      });
      assert.equal(upgraded.totals({ jobId: "job_a" }).calls, 1);
    } finally {
      upgraded.close();
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
