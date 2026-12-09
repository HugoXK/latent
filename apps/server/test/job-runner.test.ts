import test from "node:test";
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { STALE_AFTER_MS, Store } from "@latent/store";
import type { AgentRuntime } from "@latent/core";
import { signJobCallback } from "@latent/adapters";
import { buildServer, jobRunnerFromEnv } from "../src/index.js";
import { JobRunner, type JobRunnerEvent } from "../src/job-runner.js";

/**
 * `#577`: the runner is the part that moves a queued row.
 *
 * Every case here drives `tickOnce()` rather than a real timer. A test that
 * started the loop and slept would be a test of `setTimeout`; the loop itself is
 * three lines (`start()` -> `#run`) and the behaviour that matters is what one
 * tick claims, refuses, retries and does not write.
 */

const SECRET = "callback-secret-for-the-job-runner-0";
const KID = "v1";
const TOKEN = randomBytes(32).toString("base64url");

type SeenJob = { id: string; kind: string; payload: unknown };

/** The runtime side of the port: record the job, and optionally answer. */
class FakeRuntime implements AgentRuntime {
  readonly jobs: SeenJob[] = [];
  failWith: Error | null = null;
  answer: ((job: SeenJob) => Promise<void>) | null = null;

  async schedule(job: SeenJob): Promise<{ ref: string }> {
    this.jobs.push(job);
    if (this.failWith) throw this.failWith;
    if (this.answer) await this.answer(job);
    return { ref: `ref-${job.id}` };
  }

  async cancel(): Promise<void> {}
}

function advancingClock(start: Date) {
  let at = start.getTime();
  return {
    now: () => new Date(at),
    advance: (ms: number) => {
      at += ms;
    },
  };
}

test("a queued job is handed to the runtime and its signed callback finishes it exactly once", async () => {
  const store = new Store(":memory:");
  const app = buildServer({ auth: { token: TOKEN }, store, callbackSecret: SECRET });
  const runtime = new FakeRuntime();
  const events: JobRunnerEvent[] = [];
  const runner = new JobRunner({ store, runtime, onEvent: (event) => events.push(event) });
  try {
    const job = store.submitJob({ kind: "incubate", key: "idea-runner-1" });
    const body = JSON.stringify({ job_id: job.id, status: "done" });
    const deliver = async (nonce: string) => {
      const timestamp = new Date().toISOString();
      const signature = signJobCallback({
        secret: SECRET,
        jobId: job.id,
        timestamp,
        nonce,
        body,
        keyId: KID,
      });
      return app.inject({
        method: "POST",
        url: "/v1/jobs/callback",
        headers: {
          "content-type": "application/json",
          "x-latent-signature": signature,
          "x-latent-kid": KID,
          "x-latent-nonce": nonce,
          "x-latent-timestamp": timestamp,
        },
        payload: body,
      });
    };
    // The runtime answers the way the port documents: it posts the signed
    // callback back to this server. Delivering it from inside `schedule` is the
    // hostile ordering (the job is still running when the callback lands), and
    // the state machine already accepts it.
    runtime.answer = async () => {
      const response = await deliver("nonce-runner-1");
      assert.equal(response.statusCode, 200, response.body);
    };

    assert.equal(await runner.tickOnce(), "scheduled");
    assert.equal(runtime.jobs.length, 1, "exactly one submission");
    const payload = runtime.jobs[0]?.payload as { seed?: { type?: string; id?: string } };
    assert.deepEqual(payload.seed, { type: "idea", id: "idea-runner-1" });
    assert.equal(store.getJob(job.id)?.status, "done");
    assert.deepEqual(
      events.map((event) => event.type),
      ["claimed", "scheduled"],
    );

    // The same delivery again: the durable nonce refuses it, so "exactly once"
    // is the callback's guarantee rather than this runner's bookkeeping.
    const replay = await deliver("nonce-runner-1");
    assert.equal(replay.statusCode, 409, replay.body);
    assert.equal(store.getJob(job.id)?.status, "done");

    // AC: no silent overwrite. The runner writes no idea, claim or gate row at
    // all -- the callback carries a status, not a result document.
    assert.deepEqual(store.counts("local"), {
      fragments: 0,
      ideas: 0,
      claims: 0,
      gates: 0,
      briefs: 0,
      constraints: 0,
    });
  } finally {
    await app.close();
  }
});

test("a budget-exhausted job never reaches the runtime and records why", async () => {
  const store = new Store(":memory:");
  const runtime = new FakeRuntime();
  const clock = advancingClock(new Date("2026-12-08T10:00:00.000Z"));
  const runner = new JobRunner({ store, runtime, now: clock.now });
  const job = store.submitJob({ kind: "incubate", key: "idea-budget-1" });
  // Spend the whole allowance on the first run, then put the job back in the
  // queue: the second claim is the case the guard exists for.
  store.claimNextJob(clock.now());
  store.setJobBudget(job.id, { unit: "credits", limit: 1 }, clock.now());
  store.spendJobBudget(job.id, 1, clock.now());
  store.scheduleRetry(job.id, { reason: "transport blip", at: clock.now() });
  clock.advance(2_000);

  assert.equal(await runner.tickOnce(), "budget_exhausted");
  assert.equal(runtime.jobs.length, 0, "the runtime is not called at all");
  const failed = store.getJob(job.id);
  assert.equal(failed?.status, "failed");
  assert.match(failed?.error ?? "", /JOB_BUDGET_EXHAUSTED: used 1\/1 credits/);
});

test("a transport failure is re-queued with the existing backoff instead of lost", async () => {
  const store = new Store(":memory:");
  const runtime = new FakeRuntime();
  runtime.failWith = new Error("connect ECONNREFUSED");
  const clock = advancingClock(new Date("2026-12-08T10:00:00.000Z"));
  const events: JobRunnerEvent[] = [];
  const runner = new JobRunner({
    store,
    runtime,
    now: clock.now,
    onEvent: (event) => events.push(event),
  });
  const job = store.submitJob({ kind: "incubate", key: "idea-retry-1" });

  assert.equal(await runner.tickOnce(), "retry_scheduled");
  const requeued = store.getJob(job.id);
  assert.equal(requeued?.status, "queued");
  assert.ok(requeued?.not_before, "a retry carries its delay");
  assert.match(
    events.filter((event) => event.type === "retry_scheduled")[0]?.type ?? "",
    /retry_scheduled/,
  );

  // Before the delay elapses, the same tick must find nothing: a claim that
  // ignored `not_before` would be a hot loop burning the budget.
  assert.equal(await runner.tickOnce(), "idle");
  assert.equal(runtime.jobs.length, 1);
});

test("attempts are exhausted into a dead letter, not a silent disappearance", async () => {
  const store = new Store(":memory:");
  const runtime = new FakeRuntime();
  runtime.failWith = new Error("upstream 502");
  const clock = advancingClock(new Date("2026-12-08T10:00:00.000Z"));
  const runner = new JobRunner({ store, runtime, now: clock.now });
  const job = store.submitJob({ kind: "incubate", key: "idea-retry-2" });

  assert.equal(await runner.tickOnce(), "retry_scheduled");
  clock.advance(5_000);
  assert.equal(await runner.tickOnce(), "retry_scheduled");
  clock.advance(10_000);
  assert.equal(await runner.tickOnce(), "dead_letter");

  assert.equal(runtime.jobs.length, 3, "one submission per attempt");
  const letters = store.listDeadLetters();
  assert.equal(letters.length, 1);
  assert.equal(letters[0]?.job_id, job.id);
  assert.match(letters[0]?.reason ?? "", /RUNTIME_UNAVAILABLE/);
  assert.equal(store.getJob(job.id)?.status, "failed");
});

test("a process that died after claiming leaves a reclaimable job, and a restart parks instead of duplicating", async () => {
  const store = new Store(":memory:");
  const runtime = new FakeRuntime();
  const start = new Date("2026-12-08T10:00:00.000Z");
  const clock = advancingClock(start);
  const job = store.submitJob({ kind: "incubate", key: "idea-crash-1" });
  // The dead process: claimed the row, then vanished before the runtime was
  // called, so nothing was submitted and no callback can arrive.
  store.claimNextJob(start);
  clock.advance(STALE_AFTER_MS + 1_000);

  const events: JobRunnerEvent[] = [];
  const runner = new JobRunner({
    store,
    runtime,
    now: clock.now,
    idleMs: 0,
    onEvent: (event) => events.push(event),
  });
  runner.start();
  await runner.stop();

  assert.deepEqual(
    events.filter((event) => event.type === "reclaimed"),
    [{ type: "reclaimed", job_ids: [job.id] }],
  );
  assert.equal(store.getJob(job.id)?.status, "paused", "paused, not re-run");
  assert.equal(runtime.jobs.length, 0, "a restart does not duplicate the work");
});

test("a claim over the running cap is refused and reported, not made", async () => {
  const store = new Store(":memory:");
  const runtime = new FakeRuntime();
  const events: JobRunnerEvent[] = [];
  const runner = new JobRunner({
    store,
    runtime,
    maxOpenJobs: 1,
    onEvent: (event) => events.push(event),
  });
  // Somebody else already has a job in flight: the cap counts running work, so
  // the claim is refused while the queued row stays queued.
  const running = store.submitJob({ kind: "incubate", key: "idea-cap-running" });
  store.claimNextJob();
  const queued = store.submitJob({ kind: "incubate", key: "idea-cap-queued" });

  assert.equal(await runner.tickOnce(), "cap_refused");
  assert.equal(runtime.jobs.length, 0);
  assert.deepEqual(
    events.filter((event) => event.type === "cap_refused"),
    [{ type: "cap_refused", running: 1, cap: 1 }],
  );
  assert.equal(store.getJob(queued.id)?.status, "queued", "the backlog is untouched");

  // A backlog is not a reason to stop: once the running job leaves, the same
  // runner drains the queue. `openJobCount()` would have refused here forever.
  store.completeJob(running.id);
  assert.equal(await runner.tickOnce(), "scheduled");
  assert.equal(runtime.jobs.length, 1);
});

test("a cap that is not a positive integer is refused at construction", () => {
  const store = new Store(":memory:");
  assert.throws(
    () => new JobRunner({ store, runtime: new FakeRuntime(), maxOpenJobs: 0 }),
    /maxOpenJobs must be a positive integer/,
  );
  assert.throws(
    () => new JobRunner({ store, runtime: new FakeRuntime(), idleMs: -1 }),
    /idleMs must be a finite non-negative number/,
  );
});

test("the runner is opt-in, and a bad cap refuses to start instead of running unbounded", () => {
  const store = new Store(":memory:");
  assert.equal(jobRunnerFromEnv(store, {}), null, "unset means off");
  assert.equal(jobRunnerFromEnv(store, { LATENT_JOB_RUNNER: "0" }), null);
  const enabled = jobRunnerFromEnv(store, { LATENT_JOB_RUNNER: "1", LATENT_RUNTIME: "none" });
  assert.ok(enabled instanceof JobRunner);
  assert.throws(
    () =>
      jobRunnerFromEnv(store, {
        LATENT_JOB_RUNNER: "1",
        LATENT_RUNTIME: "none",
        LATENT_MAX_OPEN_JOBS: "0",
      }),
    /maxOpenJobs must be a positive integer/,
  );
});
