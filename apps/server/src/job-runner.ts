/**
 * The job runner: the loop that turns a queued row into a runtime call (`#577`).
 *
 * `#184` gave the store a job state machine and a reclaim for a dead worker;
 * `#197` gave it an atomic claim, a retry delay, a dead letter and a budget
 * ledger; `#183`/`#202` gave the server a signed callback route. Nothing joined
 * them: a queued job stayed a row that never moved. This module is that join,
 * and it is deliberately small enough to read in one sitting:
 *
 * 1. reclaim what a dead process left `running`, once, at start;
 * 2. claim one queued job with the existing single-statement claim, refusing
 *    the claim while more jobs are open than the cap allows;
 * 3. read the job's budget ledger *before* the runtime is called, and fail the
 *    job with a readable reason when the allowance is gone;
 * 4. hand the job to the configured `AgentRuntime`; a transport failure goes
 *    back through `scheduleRetry()`, which owns the backoff and the dead letter;
 * 5. touch a submitted-but-unfinished job on an idle tick, so the stale-time
 *    sweep can still tell "still working" from "the process died".
 *
 * **Completion is not this module's.** A job ends `done` when the signed
 * callback arrives at `POST /v1/jobs/callback`, and `completeJobOnce()` spends
 * the nonce in the same transaction that flips the status (`#183`). The runner
 * therefore never writes `done` and never applies a result: the callback body
 * carries a status, not an incubation document, so inventing a result path here
 * would be a second, unchecked writer to the idea. `#577`'s "apply the result"
 * clause is recorded as not implementable against the current protocol in
 * `docs/decisions/0094-job-runner.md`.
 */
import type { AgentRuntime } from "@latent/core";
import type { DeadLetter, Job, JobBudget, Store } from "@latent/store";

/** The store surface the runner uses; named so a fake is a two-line object. */
export interface JobRunnerStore {
  claimNextJob(at?: Date): Job | null;
  failJob(id: string, reason: string, at?: Date): Job;
  getJob(id: string): Job | null;
  getJobBudget(id: string): JobBudget | null;
  openJobCount(): number;
  runningJobCount(): number;
  reclaimStaleJobs(now?: Date): Job[];
  scheduleRetry(
    id: string,
    options: { reason: string; at?: Date },
  ): { kind: "job"; job: Job } | { kind: "dead_letter"; letter: DeadLetter };
  touchJob(id: string, at?: Date): Job;
}

/**
 * What the runner did on a tick, and what it reported.
 *
 * The events are the "visible in logs/metrics, not silent" half of the card: a
 * refused claim and an exhausted budget both leave a line a person can find,
 * because a job that stops without saying why is the failure mode `#197` chose
 * a dead letter over.
 */
export type JobRunnerEvent =
  | { type: "reclaimed"; job_ids: string[] }
  | { type: "cap_refused"; running: number; cap: number }
  | { type: "claimed"; job_id: string; attempt: number }
  | { type: "scheduled"; job_id: string; ref: string }
  | { type: "retry_scheduled"; job_id: string; reason: string }
  | { type: "dead_letter"; job_id: string; reason: string; attempts: number }
  | { type: "budget_exhausted"; job_id: string; reason: string };

/** What one tick did; `idle` means "nothing queued", not "failed". */
export type JobRunnerTick =
  | "idle"
  | "cap_refused"
  | "budget_exhausted"
  | "scheduled"
  | "retry_scheduled"
  | "dead_letter";

export interface JobRunnerOptions {
  store: JobRunnerStore;
  runtime: AgentRuntime;
  /**
   * How many jobs may be `running` before a claim is refused. Defaults to 3.
   *
   * Deliberately not `openJobCount()`: that counts queued and paused rows too,
   * and a cap read from it would refuse every claim the moment a backlog existed
   * — a runner that stops when there is work is worse than no runner. The cap is
   * work in flight; the open count stays the submission guard `#197` built.
   * A cap that is not a positive integer is refused rather than ignored, because
   * a silently disabled cap is an unbounded worker.
   */
  maxOpenJobs?: number;
  /** How long an idle tick waits before it looks again. */
  idleMs?: number;
  /** Injected clock; every store call that takes a time gets this one. */
  now?: () => Date;
  /** Injected wait, so a test never sleeps for real. */
  sleep?: (ms: number) => Promise<void>;
  /** Where a tick's outcome goes; the server logs it, a test collects it. */
  onEvent?: (event: JobRunnerEvent) => void;
}

const DEFAULT_MAX_OPEN_JOBS = 3;
const DEFAULT_IDLE_MS = 250;

type RunnerState = "idle" | "running" | "stopping" | "stopped";

export class JobRunner {
  readonly #store: JobRunnerStore;
  readonly #runtime: AgentRuntime;
  readonly #maxOpenJobs: number;
  readonly #idleMs: number;
  readonly #now: () => Date;
  readonly #sleep: (ms: number) => Promise<void>;
  readonly #onEvent: (event: JobRunnerEvent) => void;
  /** Jobs this runner handed to the runtime that have not left `running`. */
  readonly #inflight = new Set<string>();
  #state: RunnerState = "idle";
  #loop: Promise<void> | null = null;

  constructor(options: JobRunnerOptions) {
    const cap = options.maxOpenJobs ?? DEFAULT_MAX_OPEN_JOBS;
    if (!Number.isInteger(cap) || cap < 1) {
      throw new Error(`job runner: maxOpenJobs must be a positive integer, got ${String(cap)}`);
    }
    const idleMs = options.idleMs ?? DEFAULT_IDLE_MS;
    if (!Number.isFinite(idleMs) || idleMs < 0) {
      throw new Error(`job runner: idleMs must be a finite non-negative number, got ${String(idleMs)}`);
    }
    this.#store = options.store;
    this.#runtime = options.runtime;
    this.#maxOpenJobs = cap;
    this.#idleMs = idleMs;
    this.#now = options.now ?? (() => new Date());
    this.#sleep = options.sleep ?? ((ms) => new Promise((resolve) => setTimeout(resolve, ms)));
    this.#onEvent = options.onEvent ?? (() => {});
  }

  /** Reclaim stale rows and start looping. Calling it twice is a no-op. */
  start(): void {
    if (this.#state !== "idle") return;
    this.#state = "running";
    const reclaimed = this.#store.reclaimStaleJobs(this.#now());
    if (reclaimed.length > 0) {
      this.#emit({ type: "reclaimed", job_ids: reclaimed.map((job) => job.id) });
    }
    this.#loop = this.#run();
  }

  /**
   * Stop between jobs. The tick in flight finishes; no new claim is made after
   * the flag flips, which is what makes SIGTERM leave the store consistent
   * instead of dropping a claim on the floor.
   */
  async stop(): Promise<void> {
    if (this.#state === "stopped") return;
    this.#state = this.#state === "idle" ? "stopped" : "stopping";
    if (this.#loop) await this.#loop;
    this.#state = "stopped";
  }

  /** The loop, exposed so a test can drive it without a timer. */
  get running(): boolean {
    return this.#state === "running";
  }

  /**
   * One step: reclaim-free, claim-and-submit exactly one job.
   *
   * Separate from `start()` on purpose. A test that had to `start()` a loop and
   * then guess when it had finished would be a flaky test of `setTimeout`; every
   * case in `job-runner.test.ts` drives `tickOnce()` and asserts on its return.
   */
  async tickOnce(): Promise<JobRunnerTick> {
    const at = this.#now();
    this.#heartbeat(at);
    const running = this.#store.runningJobCount();
    if (running >= this.#maxOpenJobs) {
      this.#emit({ type: "cap_refused", running, cap: this.#maxOpenJobs });
      return "cap_refused";
    }
    const job = this.#store.claimNextJob(at);
    if (!job) return "idle";
    this.#emit({ type: "claimed", job_id: job.id, attempt: job.attempts });

    const budget = this.#store.getJobBudget(job.id);
    if (budget && budget.used >= budget.limit) {
      // The runtime is not called at all: a job that has spent its allowance
      // must not spend more of it discovering that it has none left.
      const reason = `JOB_BUDGET_EXHAUSTED: used ${budget.used}/${budget.limit} ${budget.unit} before the runtime was called`;
      this.#store.failJob(job.id, reason, at);
      this.#emit({ type: "budget_exhausted", job_id: job.id, reason });
      return "budget_exhausted";
    }

    try {
      const { ref } = await this.#runtime.schedule({
        id: job.id,
        kind: job.kind,
        payload: {
          seed: { type: "idea", id: job.key },
          since: job.created_at,
        },
      });
      this.#inflight.add(job.id);
      this.#emit({ type: "scheduled", job_id: job.id, ref });
      return "scheduled";
    } catch (error) {
      const reason = `RUNTIME_UNAVAILABLE: ${error instanceof Error ? error.message : String(error)}`;
      const outcome = this.#store.scheduleRetry(job.id, { reason, at });
      if (outcome.kind === "dead_letter") {
        this.#emit({
          type: "dead_letter",
          job_id: job.id,
          reason,
          attempts: outcome.letter.attempts,
        });
        return "dead_letter";
      }
      this.#emit({ type: "retry_scheduled", job_id: job.id, reason });
      return "retry_scheduled";
    }
  }

  async #run(): Promise<void> {
    while (this.#state === "running") {
      const outcome = await this.tickOnce();
      if (outcome === "idle" || outcome === "cap_refused") {
        await this.#sleep(this.#idleMs);
      }
    }
  }

  /**
   * A submitted job stays `running` until its callback arrives. Touching it here
   * is the heartbeat `reclaimStaleJobs()` reads: without it a slow runtime would
   * be swept up as dead on the next boot and paused mid-run (`#184` AC2).
   */
  #heartbeat(at: Date): void {
    for (const id of this.#inflight) {
      const job = this.#store.getJob(id);
      if (!job || job.status !== "running") {
        this.#inflight.delete(id);
        continue;
      }
      this.#store.touchJob(id, at);
    }
  }

  #emit(event: JobRunnerEvent): void {
    this.#onEvent(event);
  }
}
