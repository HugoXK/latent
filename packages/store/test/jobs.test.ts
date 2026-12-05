import test from "node:test";
import assert from "node:assert/strict";
import { Store } from "../src/index.js";

/**
 * #184 AC1/AC2: a job that was running when the process died must not stay
 * running forever. These tests are the red half: `submitJob` and
 * `reclaimStaleJobs` do not exist on `Store` yet, so every case below fails on
 * the unbroken tip before the fix.
 */

test("submitJob records a queued job with an id", () => {
  const store = new Store(":memory:");
  try {
    const job = store.submitJob({ kind: "incubate", key: "idea-1" });
    assert.match(job.id, /^job_/);
    assert.equal(job.status, "queued");
    assert.equal(store.getJob(job.id)?.status, "queued");
  } finally {
    store.close();
  }
});

test("a crashed running job is reclaimed", () => {
  const store = new Store(":memory:");
  try {
    const job = store.submitJob({
      kind: "incubate",
      key: "idea-1",
      checkpoint: '{"segment":2}',
      // Every clock is explicit: a fixture that read `new Date()` passed at
      // 23:39Z and failed in CI at 00:39Z, because the row was then *newer*
      // than the sweep's cutoff. A recovery test must not depend on wall time.
      at: new Date("2026-12-05T00:00:00.000Z"),
    });
    store.transitionJob(job.id, "running", new Date("2026-12-05T00:00:10.000Z"));
    // The process dies here: the row still says running, and its clock stops.

    const reclaimed = store.reclaimStaleJobs(new Date("2026-12-05T00:30:00.000Z"));
    assert.deepEqual(
      reclaimed.map((entry) => entry.id),
      [job.id],
    );
    const after = store.getJob(job.id);
    assert.equal(after?.status, "paused");
    assert.equal(after?.checkpoint, '{"segment":2}');
    assert.equal(after?.attempts, 1);
  } finally {
    store.close();
  }
});

test("a job that is not stale is left alone", () => {
  const store = new Store(":memory:");
  try {
    const job = store.submitJob({
      kind: "incubate",
      key: "idea-2",
      at: new Date("2026-12-05T00:00:00.000Z"),
    });
    store.transitionJob(job.id, "running", new Date("2026-12-05T00:00:10.000Z"));
    // 20 s later: well inside the 10 min window, so it is a live job.
    const reclaimed = store.reclaimStaleJobs(new Date("2026-12-05T00:00:30.000Z"));
    assert.deepEqual(reclaimed, []);
    assert.equal(store.getJob(job.id)?.status, "running");
  } finally {
    store.close();
  }
});

test("an illegal transition is refused by name", () => {
  const store = new Store(":memory:");
  try {
    const job = store.submitJob({ kind: "incubate", key: "idea-3" });
    store.transitionJob(job.id, "running");
    store.transitionJob(job.id, "done");
    assert.throws(() => store.transitionJob(job.id, "running"), /JOB_INVALID_TRANSITION/);
  } finally {
    store.close();
  }
});

test("a repeat submit returns the same job, not a second one", () => {
  const store = new Store(":memory:");
  try {
    const first = store.submitJob({ kind: "incubate", key: "idea-4" });
    const second = store.submitJob({ kind: "incubate", key: "idea-4" });
    assert.equal(second.id, first.id);
    assert.equal(store.openJobCount(), 1);
  } finally {
    store.close();
  }
});

test("cancel frees the slot and the key", () => {
  const store = new Store(":memory:");
  try {
    const job = store.submitJob({ kind: "incubate", key: "idea-5" });
    store.transitionJob(job.id, "running");
    assert.equal(store.openJobCount(), 1);
    const cancelled = store.cancelJob(job.id);
    assert.equal(cancelled.status, "cancelled");
    assert.equal(store.openJobCount(), 0);
    const again = store.submitJob({ kind: "incubate", key: "idea-5" });
    assert.notEqual(again.id, job.id);
    assert.equal(again.status, "queued");
  } finally {
    store.close();
  }
});

test("cancelling a finished job is a no-op, not an error", () => {
  const store = new Store(":memory:");
  try {
    const job = store.submitJob({ kind: "incubate", key: "idea-6" });
    store.transitionJob(job.id, "running");
    store.transitionJob(job.id, "done");
    assert.equal(store.cancelJob(job.id).status, "done");
  } finally {
    store.close();
  }
});

test("a heartbeating job is not reclaimed, however long it runs", () => {
  const store = new Store(":memory:");
  try {
    const start = new Date("2026-12-05T00:00:00.000Z");
    const job = store.submitJob({ kind: "incubate", key: "idea-7", at: start });
    store.transitionJob(job.id, "running", start);
    // A 40-minute segment, beating every 5 minutes: the sweep must never see it
    // as dead, because `updated_at` keeps moving while the work does.
    for (let minute = 5; minute <= 40; minute += 5) {
      const beat = new Date(start.getTime() + minute * 60_000);
      store.touchJob(job.id, beat);
      assert.deepEqual(store.reclaimStaleJobs(beat), []);
      assert.equal(store.getJob(job.id)?.status, "running");
    }
  } finally {
    store.close();
  }
});

test("a job silent past the window is reclaimed even after one heartbeat", () => {
  const store = new Store(":memory:");
  try {
    const start = new Date("2026-12-05T00:00:00.000Z");
    const job = store.submitJob({ kind: "incubate", key: "idea-8", at: start });
    store.transitionJob(job.id, "running", start);
    store.touchJob(job.id, new Date(start.getTime() + 5 * 60_000));
    // The heartbeat stops at +5 min; at +20 min the worker is 15 min silent.
    const reclaimed = store.reclaimStaleJobs(new Date(start.getTime() + 20 * 60_000));
    assert.deepEqual(
      reclaimed.map((entry) => entry.id),
      [job.id],
    );
    assert.equal(store.getJob(job.id)?.attempts, 1);
  } finally {
    store.close();
  }
});

test("only a running job can heartbeat", () => {
  const store = new Store(":memory:");
  try {
    const job = store.submitJob({ kind: "incubate", key: "idea-9" });
    assert.throws(() => store.touchJob(job.id), /JOB_NOT_RUNNING/);
  } finally {
    store.close();
  }
});

test("a failed job records why", () => {
  const store = new Store(":memory:");
  try {
    const job = store.submitJob({ kind: "incubate", key: "idea-10" });
    store.transitionJob(job.id, "running");
    const failed = store.transitionJob(job.id, "failed", undefined, "model returned 529");
    assert.equal(failed.status, "failed");
    assert.equal(failed.error, "model returned 529");
  } finally {
    store.close();
  }
});

test("a corrupted status is a JobError, not a TypeError", async () => {
  const { mkdtempSync, rmSync } = await import("node:fs");
  const { tmpdir } = await import("node:os");
  const { join } = await import("node:path");
  const { DatabaseSync } = await import("node:sqlite");
  const dir = mkdtempSync(join(tmpdir(), "latent-jobs-"));
  const file = join(dir, "store.db");
  try {
    const store = new Store(file);
    const job = store.submitJob({ kind: "incubate", key: "idea-11" });
    store.close();
    const db = new DatabaseSync(file);
    db.prepare("UPDATE jobs SET status = 'teleported' WHERE id = ?").run(job.id);
    db.close();
    const reopened = new Store(file);
    try {
      assert.throws(() => reopened.transitionJob(job.id, "running"), /JOB_UNKNOWN_STATUS/);
    } finally {
      reopened.close();
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
