# 0077 — The queue claims one row in one statement, and a budget stops a job before it spends

- Status: proposed (this record lands with the change it describes; `#197`'s
  commit 3, queue, budget, retry and dead letter)
- Date: 2026-12-06
- Decision owner: Latent Dev Lead, reviewed by `HugoXK-bot`
- Context issue: #197, group G5 (`#183 #184 #197 #202`)

## Context

`#184` gave Latent a job state machine in `packages/store/src/index.ts`:
`jobs`, `JOB_TRANSITIONS`, `submitJob`, `transitionJob`, `touchJob`,
`reclaimStaleJobs`, `resumeJob`. What it did not give is a way for a worker to
*take* a job, and a way to stop one that has spent its allowance. Without the
first, two workers run the same row. Without the second, the only budget check is
inside a single adapter call, so a job that calls the model forty times is
unmetered in aggregate and nothing tells the user why it stopped.

## Decision

**1. The claim is one statement, not a read and a write.**

```sql
UPDATE jobs SET status = 'running', attempts = attempts + 1, updated_at = ?
 WHERE id = (SELECT id FROM jobs WHERE status = 'queued' ORDER BY created_at, id LIMIT 1)
   AND status = 'queued'
RETURNING *
```

`SELECT` then `UPDATE … WHERE id = ?` passes a single-worker test and fails the
moment a second connection runs: both read the same queued row, both write it, and
the second overwrites the first worker's ownership. The correlated `AND status =
'queued'` re-checks the row inside the write, so the loser matches nothing and
gets `null`. `packages/store/test/job-queue.test.ts` opens two `Store` handles on
one file for exactly this reason.

**2. `paused` is never claimed.**

After a crash, `reclaimStaleJobs()` parks `running` rows as `paused` and
`resumeJob()` is the only edge back. A queue that quietly re-claimed them would
turn "this died, look at it" into "this ran again", which is the failure mode
`#184` chose `paused` to avoid.

**3. The budget is a ledger, and its unit is a closed set.**

`job_budget(job_id, unit, "limit", used, updated_at)`, `unit ∈ {credits, tokens,
CNY}`, `"limit" > 0`, `used >= 0` — enforced by `CHECK` constraints as well as by
`setJobBudget`, because the SQL is what survives a caller that bypasses the API.
An unknown unit is refused with `JOB_BUDGET_INVALID_UNIT` rather than coerced: a
ledger in a currency the guard does not read is an unmetered job that believes it
is metered.

**4. Exhaustion fails the job and writes the event in one transaction.**

`spendJobBudget()` decides `used + delta > limit` before returning to the caller,
so the guarded model call cannot happen. On overrun it writes the `failed`
transition **and** the `job.budget_exhausted` event inside one `BEGIN IMMEDIATE`,
then throws `JOB_BUDGET_EXHAUSTED` after the commit — throwing inside the block
would roll back the very record the user needs. This is the one place where
`transitionJob`'s transaction had to be split into `transitionJob` (owns a
transaction) and `#transitionJobInTx` (does not), because the nested-transaction
guard in `transaction()` famously refuses the second `BEGIN`.

**5. Spending on a job that is not running is refused by name.**

`JOB_BUDGET_NOT_RUNNING` rather than a silent no-op, and `JOB_BUDGET_NOT_FOUND`
when no ledger exists: a job that has no budget does not get to spend an infinite
one by omission.

**6. A retry is a delay, and a dead letter is a new job.**

`scheduleRetry()` re-queues a running job with `not_before = at + baseDelayMs *
2^(attempts-1)` and a `running -> queued` edge, so `#184`'s machine gains one
transition rather than a second machine. The delay lives in `job_retry`, not in a
`jobs.not_before` column: `ALTER TABLE ... ADD COLUMN` is not idempotent, and the
migration tests here build a current schema, rewind `user_version` and reopen it —
such a migration fails with "duplicate column name" on a table that already has
it, which is exactly what happened on the first attempt. A `CREATE TABLE IF NOT
EXISTS` survives that rewind, and `claimNextJob()` skips rows whose
`job_retry.not_before` is in the future, deleting the row once the job is claimed.

When attempts are exhausted the job does not vanish: it fails with a readable
reason and leaves a `dead_letter` row. `replayDeadLetter()` refuses a model
principal with `JOBDLQ_FORBIDDEN` — replaying is re-spending budget on work that
already failed, which is a decision (`#201`'s rule) — and it creates a **new**
queued job rather than reviving the failed one, so `failed` stays terminal and
"replayed twice" is refused with `JOBDLQ_ALREADY_REPLAYED` instead of duplicated.

## Not in this record

No distributed queue, no Redis, no UI panel — `#197`'s non-goals, unchanged. The
`dead_letter` and `job_retry` rows are never pruned here; that is `#283`'s
retention problem, and this record adds two tables to its list.

## Consequences

- A worker holds at most one claimed job per call; nothing coordinates workers
  beyond SQLite's write lock, which is the point (A1: single process suffices,
  schema stays multi-worker safe).
- `jobs.attempts` is the count of claims, so a retry policy built on it later
  counts claims rather than failures; that is noted here because AC4 will need to
  decide which it means.
- The ledger grows one row per job and is never pruned by this record. Retention
  is `#283`'s problem, and this table will need to be listed there.
