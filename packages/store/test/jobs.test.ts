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
