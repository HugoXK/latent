import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Store } from "../src/index.js";

/**
 * #197 commit 3: a queue over the #184 state machine, and a budget ledger that
 * stops a job before the model call rather than after it.
 *
 * The red half of this file was written against the tip before `claimNextJob`
 * and `setJobBudget` existed; every case below failed with
 * "claimNextJob is not a function" and then passed against the change in the
 * same commit. The two-connection case is the one that matters: a
 * read-then-write claim passes a single-worker test and loses a race here.
 */

function fileDatabase(): { file: string; cleanup: () => void } {
  const dir = mkdtempSync(join(tmpdir(), "latent-queue-"));
  return {
    file: join(dir, "store.db"),
    cleanup: () => rmSync(dir, { recursive: true, force: true }),
  };
}

test("two workers cannot claim the same job", () => {
  const { file, cleanup } = fileDatabase();
  try {
    const first = new Store(file);
    // The second connection is the second worker: same file, its own handle,
    // which is the only arrangement in which a claim race is real.
    const worker = new Store(file);
    try {
      const job = first.submitJob({ kind: "incubate", key: "idea-1" });

      const claimed = first.claimNextJob(new Date("2026-12-06T00:00:10.000Z"));
      assert.equal(claimed?.id, job.id, "the first claim gets the queued job");
      assert.equal(claimed?.status, "running");

      const stolen = worker.claimNextJob(new Date("2026-12-06T00:00:11.000Z"));
      assert.equal(stolen, null, "the second worker must not see the same row");
      assert.equal(worker.getJob(job.id)?.status, "running");
    } finally {
      first.close();
      worker.close();
    }
  } finally {
    cleanup();
  }
});

test("claimNextJob takes queued rows only, never paused ones", () => {
  const store = new Store(":memory:");
  try {
    const paused = store.submitJob({ kind: "incubate", key: "idea-2" });
    store.transitionJob(paused.id, "running", new Date("2026-12-06T00:00:00.000Z"));
    // A run that died and was swept back: resuming it is a decision (#184),
    // so the queue must not make that decision by accident.
    store.reclaimStaleJobs(new Date("2026-12-06T01:00:00.000Z"));
    assert.equal(store.getJob(paused.id)?.status, "paused");

    assert.equal(store.claimNextJob(new Date("2026-12-06T01:00:01.000Z")), null);
    assert.equal(store.getJob(paused.id)?.status, "paused");
  } finally {
    store.close();
  }
});

test("a finished job is not claimed twice", () => {
  const store = new Store(":memory:");
  try {
    const job = store.submitJob({ kind: "incubate", key: "idea-3" });
    const claimed = store.claimNextJob(new Date("2026-12-06T00:00:00.000Z"));
    assert.equal(claimed?.id, job.id);
    const done = store.completeJob(job.id, new Date("2026-12-06T00:00:05.000Z"));
    assert.equal(done.status, "done");
    assert.equal(store.claimNextJob(new Date("2026-12-06T00:00:06.000Z")), null);
  } finally {
    store.close();
  }
});

test("a budget overrun fails the job and writes job.budget_exhausted", () => {
  const store = new Store(":memory:");
  try {
    const job = store.submitJob({ kind: "incubate", key: "idea-4" });
    store.transitionJob(job.id, "running", new Date("2026-12-06T00:00:00.000Z"));
    store.setJobBudget(job.id, { unit: "credits", limit: 10 });

    assert.equal(store.spendJobBudget(job.id, 6, new Date("2026-12-06T00:00:01.000Z")), 4);

    assert.throws(
      () => store.spendJobBudget(job.id, 5, new Date("2026-12-06T00:00:02.000Z")),
      /JOB_BUDGET_EXHAUSTED/,
    );

    const failed = store.getJob(job.id);
    assert.equal(failed?.status, "failed");
    assert.match(failed?.error ?? "", /budget/);

    // The notification is the event, and it is written in the same
    // transaction as the failure: a failed job nobody can see is the bug
    // this card exists to prevent.
    const types = store.listEvents("local", `job:${job.id}`).map((event) => event.type);
    assert.ok(types.includes("job.budget_exhausted"), `events: ${types.join(",")}`);

    // Spending after the failure is refused for the reason that matters: the
    // job is gone, not that the number is large.
    assert.throws(() => store.spendJobBudget(job.id, 1), /JOB_BUDGET_NOT_RUNNING/);
  } finally {
    store.close();
  }
});

test("a budget in an unknown unit is refused, not coerced", () => {
  const store = new Store(":memory:");
  try {
    const job = store.submitJob({ kind: "incubate", key: "idea-5" });
    assert.throws(
      () => store.setJobBudget(job.id, { unit: "euros" as unknown as "credits", limit: 5 }),
      /JOB_BUDGET_INVALID_UNIT/,
    );
    assert.throws(
      () => store.setJobBudget(job.id, { unit: "tokens", limit: 0 }),
      /JOB_BUDGET_INVALID_LIMIT/,
    );
    assert.throws(
      () => store.setJobBudget(job.id, { unit: "CNY", limit: 1.5 }),
      /JOB_BUDGET_INVALID_LIMIT/,
    );
  } finally {
    store.close();
  }
});

/**
 * #197 AC4: a retry gets a delay rather than a spin, and a job that has used up
 * its attempts becomes something a person can look at and re-run. The replay is
 * human-only because re-running a dead letter is re-spending budget on work that
 * already failed — a model must not be able to decide that for itself.
 */

test("a retryable job is re-queued after a delay, not spun immediately", () => {
  const store = new Store(":memory:");
  try {
    const job = store.submitJob({ kind: "incubate", key: "idea-6" });
    const at = new Date("2026-12-06T00:00:00.000Z");
    store.claimNextJob(at); // attempts = 1

    const retried = store.scheduleRetry(job.id, {
      reason: "model returned 529",
      baseDelayMs: 1000,
      at,
    });
    assert.equal(retried.kind, "job");
    const queued = retried.job;
    assert.equal(queued.status, "queued");
    assert.equal(queued.not_before, "2026-12-06T00:00:01.000Z");

    // The delay is what makes this a retry instead of a hot loop: the same
    // instant must not see the job again.
    assert.equal(store.claimNextJob(at), null);
    const later = store.claimNextJob(new Date("2026-12-06T00:00:01.001Z"));
    assert.equal(later?.id, job.id);
    assert.equal(later?.attempts, 2);
  } finally {
    store.close();
  }
});

test("a retry backs off further on each attempt", () => {
  const store = new Store(":memory:");
  try {
    const job = store.submitJob({ kind: "incubate", key: "idea-7" });
    const at = new Date("2026-12-06T00:00:00.000Z");
    store.claimNextJob(at);
    const first = store.scheduleRetry(job.id, { reason: "529", baseDelayMs: 1000, at });
    assert.equal(first.kind, "job");
    assert.equal(first.job.not_before, "2026-12-06T00:00:01.000Z");

    store.claimNextJob(new Date("2026-12-06T00:00:02.000Z")); // attempts = 2
    const second = store.scheduleRetry(job.id, {
      reason: "529",
      baseDelayMs: 1000,
      at: new Date("2026-12-06T00:00:02.000Z"),
    });
    assert.equal(second.kind, "job");
    // 2^(2-1) * 1000: the delay doubles, it does not repeat.
    assert.equal(second.job.not_before, "2026-12-06T00:00:04.000Z");
  } finally {
    store.close();
  }
});

test("exhausted attempts become a dead letter, and the job fails saying so", () => {
  const store = new Store(":memory:");
  try {
    const job = store.submitJob({ kind: "incubate", key: "idea-8" });
    let at = new Date("2026-12-06T00:00:00.000Z");
    store.claimNextJob(at);

    // maxAttempts defaults to 3. Attempt 1 is spent, so two more claims must
    // still be possible before the letter.
    for (let attempt = 2; attempt <= 3; attempt += 1) {
      const retried = store.scheduleRetry(job.id, { reason: "529", baseDelayMs: 1, at });
      assert.equal(retried.kind, "job");
      at = new Date(Date.parse(retried.job.not_before ?? "") + 1);
      assert.equal(store.claimNextJob(at)?.attempts, attempt);
    }

    const dead = store.scheduleRetry(job.id, { reason: "529 again", baseDelayMs: 1, at });
    assert.equal(dead.kind, "dead_letter");

    const failed = store.getJob(job.id);
    assert.equal(failed?.status, "failed");
    assert.match(failed?.error ?? "", /retries exhausted/);
    assert.equal(store.listDeadLetters().length, 1);
    assert.equal(store.listDeadLetters()[0]?.job_id, job.id);
  } finally {
    store.close();
  }
});

test("a dead letter is replayed by a human and refused to a model", () => {
  const store = new Store(":memory:");
  try {
    const job = store.submitJob({ kind: "incubate", key: "idea-9" });
    store.claimNextJob(new Date("2026-12-06T00:00:00.000Z"));
    const dead = store.scheduleRetry(job.id, { reason: "529", maxAttempts: 1 });
    assert.equal(dead.kind, "dead_letter");

    assert.throws(
      () => store.replayDeadLetter(dead.letter.id, { id: "model-1", kind: "model" }),
      /JOBDLQ_FORBIDDEN/,
    );
    assert.equal(store.listDeadLetters()[0]?.replayed_job_id, null);

    const replay = store.replayDeadLetter(dead.letter.id, { id: "hugo", kind: "human" });
    // A replay is a new job: the failed row keeps its history, and the queue
    // gets a row it can claim without a terminal state growing an edge.
    assert.notEqual(replay.id, job.id);
    assert.equal(replay.status, "queued");
    assert.equal(store.getJob(job.id)?.status, "failed");
    assert.equal(store.listDeadLetters()[0]?.replayed_job_id, replay.id);
    assert.equal(store.listDeadLetters()[0]?.replayed_by, "hugo");

    assert.throws(
      () => store.replayDeadLetter(dead.letter.id, { id: "hugo", kind: "human" }),
      /JOBDLQ_ALREADY_REPLAYED/,
    );
  } finally {
    store.close();
  }
});

test("a claimed retry forgets its old delay instead of reusing it", () => {
  const store = new Store(":memory:");
  try {
    const job = store.submitJob({ kind: "incubate", key: "idea-10" });
    const at = new Date("2026-12-06T00:00:00.000Z");
    store.claimNextJob(at);
    const first = store.scheduleRetry(job.id, { reason: "529", baseDelayMs: 1000, at });
    assert.equal(first.kind, "job");

    // Claiming consumes the delay; a stale row would make the next retry start
    // from the *old* instant and hand back a delay that already elapsed.
    const claimedAt = new Date("2026-12-06T00:00:05.000Z");
    assert.equal(store.claimNextJob(claimedAt)?.id, job.id);
    const second = store.scheduleRetry(job.id, { reason: "529", baseDelayMs: 1000, at: claimedAt });
    assert.equal(second.kind, "job");
    // attempts is 2, so still 2 s -- but measured from claimedAt, not from at.
    assert.equal(second.job.not_before, "2026-12-06T00:00:07.000Z");
    assert.equal(store.claimNextJob(new Date("2026-12-06T00:00:06.000Z")), null);
  } finally {
    store.close();
  }
});

test("runningJobCount counts work in flight, not the backlog (#577)", () => {
  const store = new Store(":memory:");
  assert.equal(store.runningJobCount(), 0);
  // Distinct instants: `claimNextJob` orders by `created_at, id`, and two rows
  // submitted in the same millisecond are ordered by their random ids, so a test
  // that names the claimed job has to place them a second apart (#601 CI).
  const first = store.submitJob({
    kind: "incubate",
    key: "kc-first",
    at: new Date("2026-12-06T00:00:00.000Z"),
  });
  store.submitJob({
    kind: "incubate",
    key: "kc-second",
    at: new Date("2026-12-06T00:00:01.000Z"),
  });
  // Two rows are open, none is running: a claim cap read from `openJobCount()`
  // would refuse here, which is the bug this number exists to avoid.
  assert.equal(store.openJobCount(), 2);
  assert.equal(store.runningJobCount(), 0);

  assert.equal(store.claimNextJob()?.id, first.id);
  assert.equal(store.runningJobCount(), 1);
  assert.equal(store.openJobCount(), 2, "claiming does not change the open set");

  store.completeJob(first.id);
  assert.equal(store.runningJobCount(), 0);
  assert.equal(store.openJobCount(), 1);
});
