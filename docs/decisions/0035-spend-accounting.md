# 0035 — Model spend has a ceiling: estimates before the call, priced usage after it

- Status: accepted (T2; a PASS at the tip is the gate)
- Date: 2026-12-02
- Owner: HugoXK
- Issue: #178
- Decision owner: HugoXK (repository owner)
- Note on numbering: `#178` was written when the next free ADR number was `0032`.
  `0032` was taken by `0032-application-service-layer.md` before this work
  started, so this decision is recorded as `0035`.

## Context

Before this change a model call had no ceiling anywhere:

- `ModelReconstructor` sent `{ model, temperature, response_format?, messages }`
  and no `max_tokens` (`grep -rn "max_tokens" apps packages --include=*.ts` → 0
  hits), so the provider picked the output length and the price.
- The response envelope's `usage` was dropped: `#call` read only
  `choices[0].message.content` (`grep -n "usage\|finish_reason"
  packages/adapters/src/model-reconstructor.ts` → 0 hits).
- The store had no usage or cost table (`MIGRATIONS` held `BASE_SCHEMA` and
  `MEMORY_SCHEMA`; `PRAGMA user_version` was 2).
- `LATENT_JOB_BUDGET_CNY` and `LATENT_DAILY_BUDGET_CNY` were never read
  (`grep -rn "BUDGET" apps packages` → 0 hits).

So "what did this idea cost" had no answer, and "stop spending" had no
implementation. The Product principle is explicit: a human decides spend, and a
model may not burn money indefinitely. A cap that is enforced after the response
is not a cap; it is a report.

## Decision

**A call is priced before it is made, and every priced response is metered — accepted, rejected or truncated — into one `model_usage` row whose `outcome` says which. The caps bound spend, not accepted spend.**

### The request carries a bound

`max_tokens` is sent on every call: `LATENT_MAX_TOKENS`, default `2048`. The
bound is what makes a pre-call estimate meaningful — without it the worst-case
output cost is unknown, so a cap could not be checked honestly.

### The estimate is conservative, and stated

Estimated CNY for one call:

```
maxTokens / 1000 * LATENT_PRICE_OUTPUT_CNY_PER_1K
  + (systemCharacters + promptCharacters) / 1000 * LATENT_PRICE_INPUT_CNY_PER_1K
```

The full output allowance is charged, not a guess at the answer's length. The
prompt and the system message are both charged, at one token per character. That
is the conservative side of a BPE tokenizer — a CJK character is about one token,
and the earlier `ceil(characters / 4)` under-counted CJK four-fold, which let a
cap be exceeded by 62% with realistic defaults. The estimate is a conservative estimate of
the priced parts, not a prediction. At one token per character it is generous for
ASCII and for the CJK case above, but a byte-level BPE can split one code point
into several tokens, so it is not a proven upper bound; it errs toward refusing a
call, never toward admitting one cheaply.

### The caps are checked before the fetch, and both are checked

`spent(job) + reserved + estimate > jobCap` and
`spent(day) + reserved + estimate > dayCap` are both evaluated before the request
leaves the machine; either one refuses. `reserved` is what in-flight calls in
this process have already claimed. The read, the check and the reservation happen
under one lock (`#reserve`), so two overlapping calls cannot both read the same
`spent` and both pass — without the lock the day cap was overrun 26-fold by two
concurrent calls. The reservation is released in a `finally` once the call is
recorded or refused, and the fetch itself stays parallel: only the decision is
serialised. The comparison is strict `>`, so an estimate exactly at the cap is
allowed (a ceiling is a ceiling). A refusal records `budget.exceeded` with
`{ limit, requested_cny, spent_cny, cap_cny }` and throws `BudgetExceededError`;
`fetch` is never called.

The day is a UTC calendar day, derived from an injectable clock, because `at`
timestamps are UTC and the store filters on the `at` prefix. A local-time day
would make the same row count in two days for two readers.

### Prices are two environment variables, both or neither

`LATENT_PRICE_INPUT_CNY_PER_1K` and `LATENT_PRICE_OUTPUT_CNY_PER_1K`. A cap needs
both: the constructor refuses `LATENT_JOB_BUDGET_CNY`/`LATENT_DAILY_BUDGET_CNY`
without prices, because a ceiling that cannot be priced is silently inert.
A priced response without a provider `usage` object is not written as a zero-cost
row: the row carries the pre-call estimate and a `usage.missing` event records
that it is an estimate, not a bill. Setting
one and not the other is a configuration error, not a partial price list: it
would price one direction at an invented zero.

When neither is set, the adapter still records the row, but with `cost_cny: 0`
and a `usage.unpriced` event carrying the model and token counts. A zero is
"cost unknown", never "accounted as zero". This is the difference between a
ledger that is empty and a ledger that lies.

### Every priced response is metered, accepted or not

`#recordUsage` runs for every response the provider returns, and the row's
`outcome` says how it ended: `accepted`, `rejected` (schema or JSON refused it)
or `truncated` (`finish_reason: "length"`). Accounting is not claim evidence: a
rejected attempt still spent real tokens, so it still gets a row. An earlier
draft metered only accepted responses, on the theory that a rejected attempt was
"just a retry"; that made the caps bound accepted spend instead of spend, and a
caller could exceed the ceiling without bound by feeding responses that always
failed the schema. Fixing it is this decision, not a follow-up.

`#recordUsage` is called outside the `parseContent` `try/catch`: a ledger write
failure is a storage error and propagates, it is not mistaken for invalid model
output and retried as a second paid call.

### Truncation is a typed refusal, not a partial parse

`finish_reason == "length"` means the provider stopped at `max_tokens`. The
payload is a fragment of JSON, so the adapter records `model.truncated`, writes
the usage row with `outcome: "truncated"` (the call was priced) and throws
`ModelReconstructionError("MODEL_OUTPUT_TRUNCATED")` before parsing. No
reconstruction is stored: no idea, no claim, no half object. `stop`, `null` and a
missing `finish_reason` are parsed normally.

### Migration

Two entries are appended to `MIGRATIONS` (`packages/store/src/index.ts`):
`USAGE_SCHEMA` takes `PRAGMA user_version` from 2 to 3, and
`USAGE_OUTCOME_SCHEMA` takes it from 3 to 4.

- 3: `model_usage(id, job_id, model, prompt_tokens, completion_tokens, cost_cny, at)`
  plus `idx_model_usage_job(job_id)`, `idx_model_usage_at(at)`.
- 4: `ALTER TABLE model_usage ADD COLUMN outcome TEXT NOT NULL DEFAULT 'accepted'`,
  so a version-3 row reads as `accepted` and no row is rewritten.

The migration lives in the store module only: no file under `data/schemas/`
changes, so the canonical schema set and its fixtures are untouched. It only
appends: `BASE_SCHEMA` and `MEMORY_SCHEMA` are not touched and no existing row is
read. A v2 database migrates on open; a v3 database gets the one `ALTER`. The
fixture is `packages/store/test/usage.test.ts`: it writes a fragment through a
current store, rewinds the file to the v2 shape (`DROP TABLE model_usage`,
`user_version = 2`, dropped indexes), reopens it and asserts version 4 plus the
fragment still present.

Rollback is the single commit: revert it, and a database at version 4 keeps an
unused column. There is no data migration to undo because nothing is rewritten.

### Human approval has no new flag

Approving an over-budget call means the operator raises
`LATENT_JOB_BUDGET_CNY` / `LATENT_DAILY_BUDGET_CNY` and reruns; the
`budget.exceeded` event records what was refused and at what cap. A
`--approve-budget` flag would collide with `#186`'s CLI flags and JSON contract
and would put a spend decision inside the model's own loop. There is no new exit
code either: the CLI prints the message and exits 1 like other refusals; the
server answers `409` with the existing `{ error: { code, message, details } }`
envelope.

## Alternatives

- **Cap the response, not the request.** Rejected: the spend happens at the
  provider; a post-hoc check cannot refuse anything.
- **Keep the four-characters-per-token estimate.** Rejected: it under-counts a
  CJK prompt four-fold, and with realistic defaults it let a cap be exceeded by
  62% (`:52-55`). The estimate now charges one token per character — generous
  for ASCII, about right for CJK, still not a proven upper bound. A real
  tokenizer stays out of scope for now: it adds a dependency whose version
  would change the estimate, while the response `usage` remains authoritative
  for the recorded cost.
- **A model price table.** Out of scope; two unit prices keep the operator in
  charge and avoid a table that goes stale silently.
- **Meter only accepted responses.** Rejected: a rejected attempt still spends
  real tokens, so reading only accepted rows makes the caps bound accepted
  spend instead of spend; a caller can then exceed the ceiling without bound by
  feeding responses that always fail the schema (`:96-105`). The probe in
  `packages/adapters/test/budget.test.ts:480-511` (`a cap without a budget guard is refused at configuration time`) is refused only because the rejected first attempt
  is a paid row.
- **Local-time day boundary.** Rejected: events are UTC and the store compares
  the `at` prefix; a second timezone would make totals irreproducible.

## Consequences

- Every priced model response is one immutable row — `accepted`, `rejected` or
  `truncated`; corrections are compensating rows, never updates.
  `Store.totals({ jobId })` and `Store.totals({ day })` answer "what did this
  job cost" and "what did today cost".
- A day's cap depends on the row `at`, so two processes with skewed clocks can
  disagree at the boundary for as long as the skew lasts.
- A rejected or truncated call still moves both caps: it is priced before it is
  made, and its row counts toward the same `Store.totals` the cap reads.
- `Store` now satisfies three ports structurally (`UsageMeter`, `EventSink`,
  `BudgetGuard`); the CLI and the server pass the same object, so the rows the
  cap reads are the rows the operator can query.
- `newId` gained the `use` prefix for usage rows.

## Risk and rollback

Risk: a cap is arithmetic on a price the operator typed; a wrong unit price
makes the ceiling wrong, not absent. Every row stores the cost it was charged at,
so a corrected price applies to future rows only, and the mismatch is visible in
the ledger rather than silently retroactive.

The refusal path is the dangerous one: a bug in the estimate or the guard could
refuse every call. The mitigation is that both caps are optional — unset means
no check — and the default install sets neither, so a broken guard cannot brick
a default configuration.

Rollback: revert the commit. A database at version 4 keeps the `outcome` column
unused, and code that predates it ignores both the column and the `model_usage`
table. No frozen path (ledger, verifier, gate engine, promotion rule)
is touched.

## Reconsider when

- A reconstruction can already spend two calls (one retry). Every priced
  response is metered today, so this trigger is satisfied and closed; it is kept
  only to record why the "accepted only" rule was wrong.
- A second process shares the same store and its own reservations: the in-process
  lock no longer bounds the total, and the reservation must move into the store
  (`BEGIN IMMEDIATE` around read + insert).
- A second currency or a provider price change makes the two `CNY_PER_1K`
  variables insufficient.
- Total spend on one job reaches the cap twice in a week: the rejection is
  telling us the default `max_tokens` or the prompt size, not the cap, is wrong.
