# 0052 — A job is a row with a state machine, and its idempotency key lives in it

- Status: proposed (T2; a PASS at the tip is the gate)
- Date: 2026-12-05
- Issue: #184 (W4-07, commit 2 of the G5 PR)
- Numbering: `0050` is `#404`'s gate-verdict-quality record, `0051` this week's
  calibration record.

## Context

The runtime port can `schedule` and `cancel` a job, and `model_usage.job_id`
already prices the calls a job makes, but nothing persists the job itself: a
process that dies mid-run leaves no row to recover, so the card's premise —
"a crashed job stays `running` forever and blocks later work" — cannot even be
observed, let alone fixed.

**The card's "现状" does not match this tip, and that changes AC4.** There is no
`incubate` command and no `MAX_OPEN_JOBS` anywhere in `packages/`, `apps/` or
`docs/` at `0281f49` (`grep -rn "MAX_OPEN_JOBS|incubate" …` returns nothing);
`docs/api.md` listed `latent job list` as `planned #187` at `0281f49`. So this record
delivers the storage half the rest depends on — the state machine, the recovery
pass, the idempotency key and the cancel — and refuses to invent a cap constant
that nothing reads. AC4 is expressed as `openJobCount()`, the set a future cap
counts, with the cancel releasing a slot proven by that count.

## Decision

1. **`jobs` is a table, not an in-memory registry** (migration 9):
   `id, kind, key, status, attempts, checkpoint, created_at, updated_at, error`.
   A row survives the process that wrote it; that is the whole point.

2. **The idempotency key is `(kind, key)`, enforced by the table.** AC3 allows
   either #170's `idempotency_keys` table or an independent unique index; this
   record chooses the index *inside* `jobs` because this key never names anything
   but a job, and a second table would need its own transaction to stay
   consistent with the first. `submitJob` looks up the open row inside the same
   `BEGIN IMMEDIATE` transaction that inserts, so a race resolves to the existing
   row instead of a duplicate.

3. **The key is held only while the job is open.** The unique index is partial:
   `WHERE status NOT IN ('done', 'failed', 'cancelled')`. Without that, AC4
   could not hold — a cancelled job would keep its key and a re-submit would
   return the cancelled row, which is the bug AC4 names.

4. **Every transition is an edge in `JOB_TRANSITIONS`, and anything else is
   `JOB_INVALID_TRANSITION`.** An edge that silently no-ops makes the machine
   unobservable: `done → running` is exactly the bug a careless resume would
   introduce. `cancelJob` is the one place a *no-op* is intended (cancelling a
   finished job changes nothing and does not throw), and it is implemented as a
   check *before* the transition rather than as a legal edge, so the edge table
   stays "what may happen to an open job".

5. **Recovery is a sweep with a heartbeat to read.** `reclaimStaleJobs(now)`
   moves `running` jobs whose last write predates `now - STALE_AFTER` to
   `paused`, keeps the checkpoint and increments `attempts`. `STALE_AFTER` is
   configurable (`LATENT_JOB_STALE_MS`, default 10 min) and `now` is injectable,
   so the test drives a fake clock instead of sleeping.

   The heartbeat is `touchJob(id)`, and it exists because the first version of
   this record wrongly assumed that a live worker keeps `updated_at` moving by
   itself. It does not: the only writes to that column were status changes, and
   `JOB_TRANSITIONS` has no `running -> running` edge, so a job that ran longer
   than `STALE_AFTER` was indistinguishable from a crash — the sweep paused it
   mid-run and a resume let a second worker take the same segment, which is the
   double-run AC2 exists to prevent. A worker now calls `touchJob` at least every
   `STALE_AFTER`; staleness therefore means "no heartbeat", not "long job". A
   self-edge on `running` was the alternative and is rejected: a heartbeat is not
   a transition, and modelling it as one would let a resume silently restart a
   job it should have re-queued.

6. **The checkpoint is an opaque string.** Each kind defines its own JSON; the
   store guarantees storage, ordering and that a resume starts from the last
   written value. Parsing it here would make every new kind a store change.

## Consequences

- `resumeJob(id)` is `transitionJob(id, 'running')` plus the checkpoint in the
  returned row: a caller that gets `paused` knows where it stopped.
- The heartbeat cadence is the caller's contract: a worker that cannot touch
  within `STALE_AFTER` will be paused and re-queued. Kinds with long single
  segments must touch from inside the segment, not between segments.
- `attempts` counts reclaims, not executions. A job that is reclaimed twice has
  `attempts = 2` and is exactly the row an operator wants to see.
- Nothing calls the sweep yet: a process crash is recovered by whichever startup
  path runs it, and that wiring is `#197`'s and the runtime adapter's, not this
  record's. Until then the API is tested directly and the tip is honest about it.
- The `MAX_OPEN_JOBS` cap, when it lands, reads `openJobCount()`; no numeric
  semantics changed here.
