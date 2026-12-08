# 0095 — One runner claims one job, and only the callback finishes it

- **Status:** proposed (lands with the change it describes)
- **Date:** 2026-12-08
- **Decision owner:** Latent Dev 2, reviewed by `HugoXK-bot`
- **Context:** #577 (group: #184, #197, #183, #202)

## Context

`#184` gave the store a job state machine and a reclaim for a dead worker, `#197`
gave it an atomic claim, a retry delay, a dead letter and a budget ledger, and
`#183`/`#202` gave the server a signed callback route. Nothing joined them: a
queued job stayed `queued` forever unless a test called `claimNextJob()` itself.
`docs/runtime.md` described the port and the queue separately and did not claim a
consumer existed.

The card asks for a runner that "on callback `done`, applies the result through
the same domain path the CLI uses, in one transaction". That path does not exist
in this repository: no CLI command applies an incubation result, the callback body
is `{ job_id, status }`, and the schema has no incubation-result document. The
claim and its automation depend on one another here, so the record states what was
built and what was not, rather than letting the PR body imply a result path.

## Decision

**1. The runner is opt-in, and off by default.**

`LATENT_JOB_RUNNER=1` starts it; unset or any other value leaves the queue
untouched. A consumer that starts by default would change what an existing
deployment does to its queue on upgrade — jobs that were queued and ignored would
begin to run and spend. The runtime comes from the same `runtimeFromEnv` the rest
of the server uses, so a missing URL pair fails closed at startup instead of
creating a loop that claims work and has nowhere to send it.

**2. One claim per tick, through the existing statement.**

`claimNextJob()` is called as it exists, inside its own transaction, including the
`AND status = 'queued'` re-check. The runner adds no second claim path and no
"claim two and hope" batching: concurrency beyond one in-process worker is out of
scope, because the store is single-writer and two processes would need the same
one-statement claim, which already exists.

**3. The budget is read before the runtime is called, not after it refuses.**

`getJobBudget()` is consulted on the claimed job; when `used >= limit` the job is
failed with `JOB_BUDGET_EXHAUSTED: used <used>/<limit> <unit>` and the runtime is
never called. `spendJobBudget()` still refuses an overrun at the point of spend —
this check exists so a job that has already exhausted its allowance does not spend
a call discovering that.

**4. A transport failure is `scheduleRetry()`, not a private retry.**

`running -> queued` with `not_before = at + baseDelayMs * 2^(attempts-1)` lives in
the store (`#197`), which also owns the dead letter when attempts run out. The
runner passes the reason and lets `claimNextJob()` skip the row until the delay
elapses; a retry loop that re-claimed immediately would burn the budget in seconds
and hide the failure mode the delay exists for.

**5. A submitted job is heartbeated while it is still `running`.**

The runtime answers asynchronously through the callback, so the job can be
`running` for longer than `STALE_AFTER_MS`. On every idle or refused tick the
runner touches the jobs it submitted but has not seen leave `running`, which is
the heartbeat `reclaimStaleJobs()` reads. Without it a slow runtime would be
reclaimed as dead on the next boot and paused mid-run (`#184` AC2).

**6. Completion is the signed callback, and the runner applies no result.**

The only writer of `done` stays `completeJobOnce()`, which spends the callback
nonce and transitions in one transaction. The runner does not write `done`, does
not call `completeJob()`, and does not write an idea, claim, gate or brief row:
with a callback body that carries no result document, any application the runner
invented would be an unchecked second writer to the ledger, which `AGENTS.md`
rule 2 and the frozen-path rule both refuse. `#577`'s "apply the result" clause is
therefore **not implemented**; it needs a schema for an incubation result and a
reviewable domain path first, and that is a scope decision for the owner and
Product, not a runner detail.

**7. The cap counts running jobs, and a refused claim says so.**

When `runningJobCount()` reaches `LATENT_MAX_OPEN_JOBS` (default 3), the claim is
not made and the refusal is emitted as an event. The number is deliberately not
`openJobCount()`: that counts `queued` and `paused` rows too, so a runner that
refused while a backlog existed would stop exactly when there is work to do. The
cap is about work in flight; `openJobCount()` stays the submission guard `#197`
built. A silently skipped queue is indistinguishable from an empty one, so the
refusal is logged.

## Consequences

- A queued job now moves without a test harness; a deployment turns the runner on
  deliberately.
- Crash recovery is `paused`, not a silent re-run: a restart parks the reclaimed
  row and a human resumes it, which matches `#184`'s choice of `paused`.
- The runner is a consumer, not a scheduler: nothing in it decides *what* to work
  on, spends above a ledger it reads, or accepts a result.
- A future "apply the incubation result" change starts from this record: it needs
  a result schema, a domain path, and its own ADR, and it must not let the runner
  write a human-decided field.
