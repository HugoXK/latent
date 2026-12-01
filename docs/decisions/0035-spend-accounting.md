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

**A call is priced before it is made and recorded after it is accepted.**

### The request carries a bound

`max_tokens` is sent on every call: `LATENT_MAX_TOKENS`, default `2048`. The
bound is what makes a pre-call estimate meaningful — without it the worst-case
output cost is unknown, so a cap could not be checked honestly.

### The estimate is conservative, and stated

Estimated CNY for one call:

```
maxTokens / 1000 * LATENT_PRICE_OUTPUT_CNY_PER_1K
  + ceil(promptCharacters / 4) / 1000 * LATENT_PRICE_INPUT_CNY_PER_1K
```

The full output allowance is charged, not a guess at the answer's length, and
the prompt is charged at four characters per token. It is an upper bound on the
priced parts, not a prediction.

### The caps are checked before the fetch, and both are checked

`spent(job) + estimate > jobCap` and `spent(day) + estimate > dayCap` are both
evaluated before the request leaves the machine; either one refuses. The
comparison is strict `>`, so an estimate exactly at the cap is allowed (a
ceiling is a ceiling). A refusal records `budget.exceeded` with
`{ limit, requested_cny, spent_cny, cap_cny }` and throws `BudgetExceededError`;
`fetch` is never called.

The day is a UTC calendar day, derived from an injectable clock, because `at`
timestamps are UTC and the store filters on the `at` prefix. A local-time day
would make the same row count in two days for two readers.

### Prices are two environment variables, both or neither

`LATENT_PRICE_INPUT_CNY_PER_1K` and `LATENT_PRICE_OUTPUT_CNY_PER_1K`. Setting
one and not the other is a configuration error, not a partial price list: it
would price one direction at an invented zero.

When neither is set, the adapter still records the row, but with `cost_cny: 0`
and a `usage.unpriced` event carrying the model and token counts. A zero is
"cost unknown", never "accounted as zero". This is the difference between a
ledger that is empty and a ledger that lies.

### Usage is recorded after the contract accepts the output

`#call` returns `{ content, promptTokens, completionTokens }` and
`reconstruct` records the row only after `parseContent` (schema validation plus
the variant rules) accepted it. A rejected response is a retry, not a stored
result; recording it would claim a job spent money on a reconstruction it does
not have.

Known limitation, recorded rather than hidden: a call whose output is rejected
(including a truncated one) spent real tokens and is **not** in the ledger, so
the meter under-counts attempts by up to one retry per reconstruction. Retry
semantics live in `#179`; if that work makes retries routine, this gap must be
revisited together with it (see Reconsider when).

### Truncation is a typed refusal, not a partial parse

`finish_reason == "length"` means the provider stopped at `max_tokens`. The
payload is a fragment of JSON, so the adapter records `model.truncated` and
throws `ModelReconstructionError("MODEL_OUTPUT_TRUNCATED")` before parsing.
Nothing is stored: no idea, no claim, no half object. `stop`, `null` and a
missing `finish_reason` are parsed normally.

### Migration

`USAGE_SCHEMA` is appended as the third entry of `MIGRATIONS`
(`packages/store/src/index.ts`), taking `PRAGMA user_version` from 2 to 3:

- `model_usage(id, job_id, model, prompt_tokens, completion_tokens, cost_cny, at)`
- `idx_model_usage_job(job_id)`, `idx_model_usage_at(at)`

It only appends: `BASE_SCHEMA` and `MEMORY_SCHEMA` are untouched, no column is
rewritten and no existing row is read. A v2 database migrates on open; a v2
binary opening a v3 database runs no migration (its loop starts at 3) and still
works, because it never reads `model_usage`. The fixture is
`packages/store/test/usage.test.ts`: it writes a fragment through a current
store, rewinds the file to the v2 shape (`DROP TABLE model_usage`,
`user_version = 2`, dropped indexes), reopens it, and asserts version 3 plus the
fragment still present.

Rollback is the single commit: revert it, and a database at version 3 keeps an
unused table. There is no data migration to undo because nothing is rewritten.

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
- **Tokenise the prompt with a real tokenizer for the estimate.** Rejected for
  now: it adds a dependency whose version would change the estimate, and the
  four-characters-per-token rule is deliberately conservative for the estimate
  (the response `usage` remains authoritative for the recorded cost).
- **A model price table.** Out of scope; two unit prices keep the operator in
  charge and avoid a table that goes stale silently.
- **Record usage before validation.** Rejected by the same reasoning as the
  decision: a rejected attempt is not a reconstruction, and a ledger that counts
  it would answer "what did this idea cost" with exceptions no query can see.
  The under-count above is the price of that consistency, and it is bounded by
  the two-attempt loop.
- **Local-time day boundary.** Rejected: events are UTC and the store compares
  the `at` prefix; a second timezone would make totals irreproducible.

## Consequences

- Every accepted model call is one immutable row; corrections are compensating
  rows, never updates. `Store.totals({ jobId })` and `Store.totals({ day })`
  answer "what did this job cost" and "what did today cost".
- A day's cap depends on the row `at`, so two processes with skewed clocks can
  disagree at the boundary for as long as the skew lasts.
- A rejected or truncated call is invisible to the caps (see the limitation
  above).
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

Rollback: revert the commit. The database keeps `model_usage` at version 3; v2
code ignores it. No frozen path (ledger, verifier, gate engine, promotion rule)
is touched.

## Reconsider when

- `#179` lands retries: if a reconstruction can spend more than two calls, the
  "accepted only" recording rule must change to record every priced response,
  or the caps will under-count systematically.
- A second currency or a provider price change makes the two `CNY_PER_1K`
  variables insufficient.
- Total spend on one job reaches the cap twice in a week: the rejection is
  telling us the default `max_tokens` or the prompt size, not the cap, is wrong.
