# Changelog

All notable changes to this project are documented here. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/) and the project uses
[Semantic Versioning](https://semver.org/spec/v2.0.0.html).

Fragments for the next release live in [`changelog.d/`](changelog.d/).

## [Unreleased]

### Added

- The claim ledger shows the evidence behind each claim (`verified_at`, `verifier`,
  per-source `url`/`title`/`span`/`snapshot_hash`), lists contradictions one by one,
  and counts `N claims · M unknowns`; renderers move to
  `apps/server/public/lib/render.js` so they are testable without a browser.
- Information-gain interviewer: `ConstraintState`, a 10-question iGEM bank with a
  blocking set, `nextQuestion` / `blockingQuestions` / `isReadyForVerification`,
  and a `constraint_states` table in the store.
- CLI `ask`, `answer` and `constraints`; API
  `GET /v1/ideas/{id}/constraints` and
  `POST /v1/ideas/{id}/constraints/answer`.
- `brief` now refuses to compile while a blocking constraint is unanswered.
- OpenAI-compatible `ModelReconstructor`: strict JSON, three variants, grade-C
  only, `inferred`/`unknown` claims, one repair, no silent fallback.
- `LATENT_RECONSTRUCTOR=model` with `LATENT_MODEL_BASE_URL`,
  `LATENT_MODEL_API_KEY`, `LATENT_MODEL_NAME` and `LATENT_MODEL_JSON_MODE`; the
  template remains the default.
- ADR 0006 (model adapter) and seven adapter tests.
- Private-fragment consent: the model adapter refuses a private fragment unless
  `LATENT_MODEL_SEND_PRIVATE=true`; the fragment is JSON-encoded and labelled
  untrusted, and the default model temperature is `0`.
- The compiler records real citation/numeric validator results and marks
  existence/vertical rules as `skipped` instead of stamping them `pass`.
- Runtime JSON Schema validation (Ajv 2020-12) at the store boundary, with a
  schema test suite.
- CI: `ci-ok` aggregate, `pr-lint`, `review-gate`, CodeQL, dependency review and
  secret scan; branch protection requires `ci-ok`, `pr-lint` and `review-gate`.
- `HugoXK-bot` invited as a collaborator with write access; the reviewer policy is
  in `.github/agent/review-policy.json`.
- The review gate reads PR reviews, PR comments and commit comments; the newest
  verdict at the head SHA wins, and a new commit voids a PASS.
- `docs/review.md` and `.github/agent/required-checks.md`.

### Planned

- The iGEM replay benchmark and the expert panel.
- Ten real fragments through the full loop.
- Generated types and a schema-drift check.

## [0.2.0] - 2026-12-04

### Added

- **#30** — Conditional questions: a question can now declare `dependsOn` conditions on earlier answers, an inapplicable question is skipped rather than asked, and the constraint state records every skip in `skipped_questions` with the unmet dependencies and whether their source was answered.

- **#47** — compiler: the brief diff covers risks, and the exports have byte-level goldens

  `BriefDiff` gains `added_risks` / `removed_risks` / `changed_risks`, keyed by the
  `risk` text; a changed risk carries the previous and next `trigger` and
  `fallback`. `renderBriefDiffMarkdown` renders the three sections and writes
  `- none` when one is empty. Existing fields are untouched, so #191 can consume
  the additions without a migration.

  `packages/core/test/golden/` now pins one compiled `Brief` and its JSON, HTML
  and Markdown exports. The test recompiles the same input, exports twice, and
  asserts byte identity apart from `compiled_at` plus an empty diff. Regenerate
  with `UPDATE_GOLDEN=1 node --test packages/core/test/exporters-golden.test.ts`.

- **#51** — added: a no-build contact sheet for fragments and ideas

  `apps/server/public/` now ships a no-build web console at `/ui` (with `/` as an
  alias): a contact sheet of fragments beside a single-idea workbench showing the
  reconstructions, the assumption and claim ledgers, the gate stack and the next
  blocking question. To feed it, `GET /v1/fragments` and `GET /v1/ideas` list
  records newest first and appear in `openapi/latent.openapi.json` and
  `CLIENT_OPERATIONS`, so the client and spec cannot drift from the routes. The
  page is same-origin only (`default-src 'self'`), keyboard-navigable, holds at
  375 px and leaves the API itself loopback-only.

- **#134** — Add the OpenAPI 3.1 description (`openapi/latent.openapi.json`) and the typed `@latent/client` workspace package, promoted out of the interviewer-priors stack so the local API contract is reviewed on its own. The description documents the twelve operations this server serves today and does not claim authentication, which `main` does not have (#164), or the five operations still on the priors stack (#262).

- **#178** — added: a spend ceiling and a per-call usage ledger for model reconstruction

  `ModelReconstructor` now sends `max_tokens` (`LATENT_MAX_TOKENS`, default 2048) and refuses a call before fetching it when the conservative estimate would take the job or the UTC day past `LATENT_JOB_BUDGET_CNY` / `LATENT_DAILY_BUDGET_CNY`, recording `budget.exceeded`. The estimate charges the system message and the prompt at one token per character, and the check plus an in-flight reservation run under one lock, so two overlapping calls cannot both slip under the same cap. Every priced response appends one `model_usage` row through the new `UsageMeter` port with an `outcome` of `accepted`, `rejected` or `truncated` — a rejected or cut-off call still costs money, so the caps bound spend and not accepted spend — priced from `LATENT_PRICE_INPUT_CNY_PER_1K` and `LATENT_PRICE_OUTPUT_CNY_PER_1K`, or flagged `usage.unpriced` when no price is configured, and `usage.missing` when a priced provider returns no `usage` (the row then carries the pre-call estimate). A cap without both unit prices is refused at configuration time. `finish_reason: "length"` is a `MODEL_OUTPUT_TRUNCATED` refusal that parses and stores nothing and records `model.truncated`. The store migrates from `user_version` 2 to 4, appending `model_usage` and then its `outcome` column; no `data/schemas/` file changes and existing tables and rows are untouched. Decision: [ADR 0035](docs/decisions/0035-spend-accounting.md).

- **#198** — memory: stable edge identity, source provenance and an owner-scoped search

  `developEdges` now mints a deterministic edge id, so a repeated develop run
  upserts the same edge instead of duplicating it, and provenance names the source
  (`develop:<fragment|claim|gate id>`). `explainConnection` traverses only
  connectivity relations, so a contradiction or supersede is never a support path,
  and `searchMemory` with an `ownerId` returns only nodes in that owner's graph.

- **#199** — added: a resurfacing ranker that explains why an idea is worth another look

  `rankResurfacing` in `packages/core` scores an unfinished idea as
  `relevance x recency x unresolved` and returns every factor it used, plus a
  one-sentence reason naming what is unresolved and how stale the idea is. The
  clock is a parameter, not a read of the machine. Resolved ideas and ideas with
  nothing open produce no recommendation at all, so the ranker cannot manufacture
  the notification noise #199 rules out. Digest scheduling, delivery, opt-out and
  the useful/not-useful signal stay out of this change.

- **#283** — audit events: `latent audit purge` deletes past the window, and only when told to

  `latent audit purge` is the destructive half of the retention window. It selects
  the events older than `LATENT_AUDIT_RETENTION_DAYS` (default 90, at most 36500) and
  deletes each one with its outbox row in one transaction. `--dry-run` reports the
  same selection and deletes nothing; a real purge refuses to run without `--yes`, so
  an operator has to look first and confirm second. Evidence-bearing events
  (`gate.decided`, `biosafety.refused`) stay unless `--include-evidence` is given, and
  the JSON report echoes `dry_run` and `include_evidence` so a transcript says which
  mode ran.

### Changed

- **#45** — - Check the compiled iGEM brief as a Markdown document: `checkBriefDocument` now reports a missing or empty unknowns section and a number on a non-table line that carries no unit, with an identifier allowlist keyed on the exact line text instead of a line pattern.

- **#121** — `latent develop` now reports a biosafety refusal machine-readably: with `--json` it prints the API's `422` envelope (`BIOSAFETY_BLOCKED` with `{category, bsl}`) on stderr, and without it `BIOSAFETY_BLOCKED: <category>`. The exit code stays `1`, and the matched term is still never echoed.

- **#136** — core: guard the hand-written Gate enums against the generated schema

  `GateStatus`, `GateFallback` and `GateDecider` are hand-written in
  `packages/core/src/types.ts` while `GeneratedSchemas.Gate` describes the same
  enums; renaming a value in `data/schemas/gate.schema.json` and regenerating used
  to leave the hand-written union compiling, so the gate contract could drift with
  `tsc --noEmit` green. Three `Equal<>` assertions now pin each union to its
  generated counterpart, so the drift is a type error at the assertion that names
  it.

- **#137** — Fail `pnpm schema:types` on an unresolved `$ref` instead of emitting `unknown`

  `scripts/generate-schema-types.ts` mapped a `$ref` that named no `$defs` entry or
  schema `$id` to `unknown`, so a typo in a schema produced a type that accepted
  anything. It now exits non-zero naming the reference, matching ADR 0021's "throws
  rather than guesses". The duplicate schema-file sort is collapsed and importing
  the generator no longer renders the schemas a second time.

- **#153** — docs(api): make the CLI exit-code and `--json` claims match the binary (#153)

  `docs/api.md` listed exit codes `0`–`5` while the CLI can only exit `0`, `1`, `2`
  and `3`, and it claimed a JSON error envelope for commands that write plain text.
  The page now carries only reachable codes, a per-command `--json` table, a
  `## Claim audit` with a file:line per implemented claim, and a `## Planned`
  section with an issue per unshipped command. `apps/cli/test/cli.test.ts` pins the
  `--json` and exit-`2` behaviour, and `apps/server/test/openapi.test.ts` binds
  `info.version` to the package version, so the next drift is a red test instead of
  a false page. The shipped list now names every dispatchable command, including
  `latent eval replay` and `latent help`. The READMEs, `SECURITY.md` and
  `docs/vision.md` no longer claim encryption at rest or runtime log redaction.

- **#154** — test: an executable invariant ledger for core, store, server and CLI

  `packages/core/test/support/invariants.ts` records the five P0 invariants
  (`hard-gate-human`, `verified-span`, `promotion`, `contradiction`, `owner-scope`)
  plus the schema boundary, each with the guard and caller line it rests on.
  `packages/core/test/invariants.test.ts` greps those lines out of the tree, runs
  one public-surface rejection test per enforced invariant per entry, pins each
  pending row's bypass with a feature test, and fuzzes every entry from one
  reproducible seed (`LATENT_FUZZ_SEED`, 200 cases per entry). `docs/invariants.md`
  is generated from the ledger and compared byte for byte. `contradiction` is
  enforced rather than pending as of `2f424378` (`#161`), with a rejection driver
  at core, server and CLI. Test-only: no runtime behaviour, schema or frozen path
  changes.

- **#155** — test: a reproducible idea-loop baseline, and a budget decision that does not read the wall clock

  `pnpm bench:baseline` measures capture, develop, a blocked brief attempt and
  retrieval at 10/100/1000 corpus entries, from a seed (`LATENT_BENCH_SEED`; a value
  that is not a non-negative integer is refused, so a baseline cannot be filed under
  `seed: null`), with the offline template reconstructor and no network call:
  `LATENT_BENCH_OFFLINE=1` now refuses `LATENT_RECONSTRUCTOR=model` instead of
  building a provider client (the flag was read by nothing before). The
  retrieval stages time `searchDetailed()` over an index built once outside the timed
  region. It prints a p50/p95 table and
  writes JSON under `data/runtime/` (git-ignored: a baseline is a number for one
  machine, not a repository artefact).

  Only the expected `ConstraintError`/`BLOCKING_CONSTRAINTS` refusal of the blocked
  brief attempt is caught; any other failure ends the run instead of being reported
  as a healthy stage.

  The pass/fail decision is separate from the report. `packages/core/test/perf-budget.test.ts`
  drives `measureWithClock()` with a clock the test advances by hand, so a budget
  overrun raises `PERF_BUDGET_EXCEEDED` naming the stage, the p95 and the budget
  without depending on runner speed. The ceilings live in
  `packages/core/test/support/perf-budgets.ts`; the measured p95s each one sits
  above, with the commit and the role that ran each run, are on
  `docs/perf/baseline-2026-12-02.md`. Tightening one is routine, loosening one is
  stated in the pull request that does it.

- **#156** — docs(security): state the threat model's data flow, STRIDE and control status (#156)

  `docs/security.md` described controls as if they shipped — AES-256-GCM encryption
  at rest, log redaction, tenant isolation — while `packages/**`/`apps/**` contain
  none of them. The page now carries the five-hop data-flow table, a STRIDE table
  whose status column is `implemented <path>:line` / `planned #N`, the four T3
  classes mapped to the threat rows and ADRs, a local-versus-hosted boundary table,
  and five abuse cases including callback replay. Encryption (`#168`), log
  redaction (`#205`), auth (`#164`), tenant isolation (`#165`) and the signed
  callback route (`#183`) are named as planned, not implemented.

- **#159** — Adopt `Store.transaction` in the application write paths (`develop`,
  `decideGates`, `compileBrief`). Each state write and its event now commit or roll
  back together, and `claims.verified` gets the outbox row the other two always had:
  before this change `compileBrief` wrote the event but enqueued no delivery row for
  it, so a consumer draining the outbox never learned the claims were verified.

- **#159** — changed: state and its event commit together, and an outbox records delivery

  `Store.transaction()` opens `BEGIN IMMEDIATE`, commits only on a clean return and
  rolls back with the caller's own error otherwise. A nested call is refused with
  `STORE_TX_NESTED`, and an `async` callback is refused with `STORE_TX_ASYNC`
  *before* the transaction opens: an async body suspends at its first `await`, so a
  check made after the callback ran would roll back an empty transaction and let the
  continuation autocommit its writes outside the lock. A generator callback is refused before `BEGIN` as
  well, because its body has not run when the callback returns. The `Sync<T>`
  signature pin turns the async mistake into a `tsc` error for TypeScript callers;
  a returned thenable (duck-typed, not just a native `Promise`) is refused after
  the return as a second net for plain-JS callers, and work such a callback already
  scheduled itself is not cancellable.

  With `#314` (merge order: this PR, then `#314`) `develop()`, `decideGate()` and
  `compileBrief()` wrap only their synchronous write block after the last `await`,
  so a model or verifier call never holds the SQLite write lock. Those call sites
  are not in this diff.

  A fifth migration adds the `outbox` table (`user_version` 4 → 5).
  `enqueueOutbox()` records one delivery row per event inside the same transaction
  as the state write. Delivery is deliberately at-least-once: `drainOutbox()` hands
  out undelivered rows without marking them and `ackOutbox(ids)` marks them after
  delivery, so a crash between the two re-delivers instead of losing the event.
  Event history is not backfilled. See `docs/decisions/0039`.

  Operator note: an existing database upgrades in place; `schemaVersion()` now
  reports 5.

- **#160** — store: outcomes are append-only and every idea version stays readable

  `putIdea` was an upsert that replaced the previous version in place, and there
  was no `outcomes` table, so `priors.ts` had nothing to read. `putIdea` now writes
  the head and an `idea_versions` row in one transaction, `getIdeaVersion` /
  `listIdeaVersions` read history back, `putOutcome` refuses a second write of the
  same id with `STORE_OUTCOME_DUPLICATE` (a correction is a new row with
  `supersedes`), a superseded version cannot be rewritten, and a replayed older
  version cannot rewind the head (`STORE_IDEA_VERSION_IMMUTABLE` in both cases).
  Migration 7 → 8 adds both tables and backfills one version row per existing
  idea. New `data/schemas/outcome.schema.json`; see
  `docs/decisions/0044-append-only-outcomes.md`.

- **#161** — A contradicted claim blocks the brief and the spec, under its own code

  `blocksBrief` now treats `contradicted` as blocking beside `unsupported`, so a claim a source rebuts no longer compiles into a brief or a spec, and both paths report it as `CONTRADICTED_CLAIMS: <ids>` instead of folding it into `UNSUPPORTED_CLAIMS`. The laundering path is closed in both directions: re-marking an `unsupported` claim `contradicted` no longer makes it compilable, and the verifier still never promotes a contradicted claim back to `verified`. CLI exit `3` and the API's `422 BRIEF_VALIDATION_FAILED` carry the issue list; no flag bypasses the judgement. ADR `0036`.

- **#162** — feat(ledger): numbers and units are a verifier judgement, and one contradicting span vetoes (#162)

  `DeterministicClaimVerifier` now compares the quantities a claim states with
  **every** span it cites (`allSpans()` replaces `firstSpan()`). Equivalent values
  across units still support (`10 mg/L` = `0.01 g/L`); `10 ng/mL` versus
  `1000 ng/mL` is `NUMERIC_MISMATCH`, `10 mg/mL` versus `10 ug/mL` is
  `UNIT_MISMATCH`, and units the gate cannot normalize (`°C`, `%`, `cfu/mL`) are
  compared by their literal unit string: a mismatch there is not one class. It
  vetoes when the gate parsed the pair and nothing on either side was left
  unparsed, and fails closed as `UNIT_NOT_COMPARABLE` only when the extractor
  could not read a numeral *and* that verdict is the gate's own for the span. A
  parsed `NUMERIC_MISMATCH` or `UNIT_MISMATCH` still vetoes when the same span also
  carries a date (both below). No word-overlap fallback and no temperature-scale
  conversion. A claim that carries a quantity its span omits is
  `NUMERIC_MISSING_IN_SPAN`; one contradicting span vetoes an otherwise supported
  claim (`CONTRADICTED_BY_SPAN`, `span_hash` names the vetoing span), while a span
  that shares too few terms stays silent. The verdict rides the existing `reason`
  string, so `ClaimVerification`, the schemas and `units.ts` are unchanged.

  A numeral the extractor cannot read (a date, an en-dash range, a factor) is
  inconclusive for its span where the gate has no parsed verdict for it: no
  support and no veto, so it cannot neutralize a contradiction another span
  states; a span the gate already vetoed stays vetoed, whatever else it carries.
  Two parsed quantities in different units (`37 °C` vs `300 K`) now veto, because
  the gate did compare them and they are not the same quantity; the
  `UNIT_NOT_COMPARABLE` verdict falls back to inconclusive only when either side
  still carries a numeral the extractor cannot parse, and `NUMERIC_MISSING_IN_SPAN`
  is a separate fail with nothing unread.

- **#163** — changed: the hard-gate and verified-span rules are schema rules, and
  `validateClaim` projects them instead of re-implementing them.

  `data/schemas/gate.schema.json` now refuses a `pass`/`waived` gate whose `hard`
  is `true` or absent unless `decided_by` is `"human"`, and
  `data/schemas/claim.schema.json` refuses a `verified` claim without a non-blank
  source span, a `verified` claim on a grade-C basis, a `contradicted` claim with no
  contradicting source, and a numeric claim without a unit. The store is the
  enforcement point, so CLI, server and embedders inherit the rules. `schemaErrors`
  is exported from `packages/core/src/schema.ts`, and `validateClaim` keeps its
  signature and its five codes as a projection of the schema. Rows already stored
  still load; the same shapes are refused on the next write, and a brief compiled
  over a legacy row answers `422 BRIEF_VALIDATION_FAILED` with the ledger code
  (previously a `500`), because compiling writes the claims back. No
  backfill, no `schema_version` bump. ADR `0037`.

- **#172** — retrieval: a query the corpus says nothing about now finds nothing (#172)

  `searchDetailed()` answered every query because the vector layer cosine-ranks
  every document, so zero-overlap queries returned a full page and callers could
  not distinguish "no evidence" from "weak evidence".

  A document is now evidence only when it covers a token of the query that more
  than half the corpus does not carry. When every query token is common there is no
  distinctive token, so the fallback uses all of them and such a document still
  ranks; that limitation is stated in `docs/retrieval.md:66-69` (`distinctive`). The score is
  coverage scaled by similarity in `[0, 1]`. `searchEvidence()` splits the result into `hits` and
  `weak` and reports `no_match` / `evidence_sufficiency`; the floor is 0.15 by
  default, per index or per query, and `LATENT_RETRIEVAL_MIN_SCORE` sets it for a
  process. A malformed floor is refused rather than treated as 0. `docs/retrieval.md`
  documents the rules.

  The rule now has a surface. `POST /v1/retrieval/search` and
  `latent search <query...>` ask one `searchEvidence()` call site over the
  corpus a person already has — their fragments and the claims attached to their
  ideas — indexed in process for one server or one command and never written to
  disk (a persistent index is #171, not this change). A query the corpus says
  nothing about answers `evidence_sufficiency: "none"` on the route and prints one
  line, `No evidence found for this query`, in the CLI; a floor outside `[0, 1]`
  is refused (`INVALID_MIN_SCORE`) rather than clamped.

- **#173** — tokenize CJK with `Intl.Segmenter` (bigram fallback), keep `not` as a scoring
  term instead of a stopword, and bind a number to its unit (`5 mg` becomes `5mg`)
  so a query for a different dose cannot match through the shared unit. BM25, the
  fusion path and `search()` are unchanged.

- **#174** — store: persist content snapshots and re-check the hash on read (#174)

  A brief cites `snapshot_hash`, but `SnapshotStore` kept the content in a `Map`,
  so after a restart the hash pointed at nothing, and nothing verified that the
  stored text still hashed to the key the claim named.

  The store gains a `snapshots` table (`hash` primary key, `content`, `url`,
  `title`, `fetched_at`; `user_version` 6 → 7), `putSnapshot()` /
  `getSnapshot()` / `listSnapshotHashes()`. `getSnapshot()` recomputes
  `sha256(content)` and throws `SNAPSHOT_HASH_MISMATCH` (a `SnapshotIntegrityError`
  carrying both hashes) instead of returning text that the cited hash no longer
  describes. `putSnapshot()` is content addressed: the same content stays one row
  whatever URL it came from.

- **#176** — core: check web, wiki, dataset and experiment sources, and demote what cannot be checked (#176)

  `existenceKind()` mapped only `registry` and `paper`; every other source kind
  returned `null` and `checkClaimExistence` skipped it, so a `verified` claim whose
  only source was a blog URL was never checked and stayed `verified`. The cache had
  no expiry either: one `exists: null` (a registry outage) was remembered for the
  life of the process.

  `ExistenceKind` gains `web`, `wiki`, `dataset` and `experiment` (with `expert`
  still unmapped — a person is not a record). `applyExistence` now distinguishes a
  provably missing object (`unsupported`), a provider that failed (`unknown`) and an
  answer that could not conclude (`inferred`). `CachedExistenceProvider` gains an
  `expires_at` per entry (10 minutes for a definitive answer, 60 seconds for a null
  answer), single-flight for a repeated concurrent query, a `maxConcurrent` limit
  (default 4) with a queue, and an injectable clock. A provider throw is caught and
  reported with the host only, never the full URL.

- **#178** — changed: a spend cap with no budget guard is refused instead of silently inert

  `ModelReconstructor` now refuses to construct when `LATENT_JOB_BUDGET_CNY` or `LATENT_DAILY_BUDGET_CNY` produced a cap but no `budget` guard was wired: without a guard the reserve step returns before any check, so the ceiling would never fire. The refusal names the cap and the missing wiring, and matches the existing cap-without-prices refusal. The CLI and the server already inject the store, so their behaviour is unchanged.

- **#179** — model: retry a transient fault, bound the whole call, and open a breaker (#179)

  A model call was all-or-nothing: the first `429`, `5xx` or dropped connection
  became a `MODEL_HTTP_ERROR`, and a request that hung spent the single
  `timeoutMs` and then failed. `reconstruct()` now retries what can be expected to
  answer differently — `429`, `5xx`, a network error, a timeout — up to
  `maxRetries` (default 2) per `#call`, so a `#call` makes at most three requests;
  because `reconstruct()` re-enters `#call` once when the first answer is unusable,
  one `reconstruct()` can make up to six requests and record up to two priced rows.
  The backoff is exponential, honours `Retry-After` in both the seconds and the
  HTTP-date form, and is capped by `retryMaxMs`. A `400` keeps `MODEL_HTTP_ERROR` and a `401`/`403` is
  `MODEL_AUTH`; neither is retried, because the same request or key would fail the
  same way.

  The error union gained `MODEL_RATE_LIMITED`, `MODEL_UPSTREAM_5XX`, `MODEL_AUTH`,
  `MODEL_NETWORK` and `MODEL_TIMEOUT` (the breaker's `MODEL_CIRCUIT_OPEN` lands with
  #333 in the same fragment), so a caller can tell
  "try later" from "the request is wrong". `maxRetries`/`deadlineMs` bound one
  `reconstruct()` end to end: when the deadline is reached during a backoff the
  call fails with `MODEL_TIMEOUT` rather than spending another request timeout.
  After `breakerThreshold` consecutive `MODEL_UPSTREAM_5XX` or `MODEL_TIMEOUT`
  failures (default 5; one failed `reconstruct()` can contribute several) a
  circuit breaker opens for `breakerCooldownMs` (default 60s): calls fail with
  `MODEL_CIRCUIT_OPEN` without a request, and the first call after the cooldown
  probes the provider. Only those two codes count: a client error, a `429` or a
  network error never opens the breaker.

  `deadlineMs` is measured once, in `reconstruct()`, and handed down to each
  request: a retry that follows an unusable answer does not get a fresh budget, and
  a response body that stops arriving after the headers is a `MODEL_TIMEOUT` rather
  than an empty answer.

  The errors are no longer free-standing classes with unrelated `code` strings.
  `ModelError` is the base type and `code` is always a `ModelErrorCode` member, so
  `catch (error) { if (error instanceof ModelError) ... }` covers the reconstructor
  failures and the spend guard alike. The spend guard's code is now
  `MODEL_BUDGET_EXCEEDED` (was `BUDGET_EXCEEDED`), and `BudgetExceededError` still
  carries `limit`, `requestedCny` and `capCny`.

  `sleepImpl`, `random` and the existing `clock` are injectable, so the retry,
  deadline and breaker behaviour is tested without real time
  (`packages/adapters/test/model-retry.test.ts`).

- **#180** — store: record which provider answered, and with which seed (#180)

  `model_usage` recorded the model alias, the tokens and the cost, so two runs of
  `latent model usage` could not tell a pinned local run from an upstream call that
  quietly changed endpoint or sampling seed.

  The table gains `provider_host` (host only, never a URL, a query string or a key)
  and `seed`. The migration backfills old rows with `'unknown'` and `NULL` instead of
  inventing an identity for a request nobody recorded, and
  `Store.listModelUsage()` reads the columns back in `at, id` order with the same
  `jobId` / `day` filter the summary uses; there is no `since` or `limit` in
  `UsageQuery` and this change adds neither.

  Store schema version moves 5 → 6; the migration tests that pin the version and the
  v4 shape follow it, and the `schema-shape` / `owner-scope` line pins in
  `docs/invariants.md` are re-rendered against the new `store/src/index.ts`.

- **#180** — model: send a seed and pin the provider identity in a replay fixture and a usage row (#180)

  `temperature: 0` is not a reproducibility guarantee, and a replay fixture only
  recorded the model alias and the output: change the endpoint, the model or the
  sampling seed and the fixture still "passed" with an answer that came from
  somewhere else.

  Every request now carries `seed`: one `crypto.randomInt` drawn once per
  reconstructor unless the caller passes `seed`. `reconstructorFromEnv()` is the
  only reader of `LATENT_MODEL_SEED` — it refuses a non-numeric value instead of
  silently ignoring it — and the constructor never reads the ambient environment,
  so an explicit `env` object is not shadowed by `process.env`. A `seed` option
  that is not a non-negative safe integer is refused with the value named.
  `ModelReconstructor.seed` and `.identity` expose what was sent.

  A fixture gains `provider: {name, base_url_host, model, temperature, seed}`.
  `base_url_host` is the host only — never the URL, its query string or the key —
  so a fixture cannot carry a credential. A replay compares the recorded identity
  with the identity the request claims and fails with
  `MODEL_REPLAY_MISMATCH`, naming the fields that differ, instead of using a
  stale answer. A pre-#180 fixture has no `provider` block and still replays; a
  recorded `"unknown"` host or a `null` seed means "not recorded", not a value to
  match. The seed stays out of the request key on purpose, so the existing
  fixtures keep resolving and the identity check is what refuses the wrong run.

  `model_usage` gains `provider_host` and `seed` (`model` already existed) with a
  migration that backfills old rows as `unknown` / NULL rather than inventing an
  identity, and `Store.listModelUsage()` reads the rows back. Store schema version
  moves 5 → 6, so the migration tests that assert the number and the v4 shape were
  updated with it.

  `data/model-replay/README.md` documents the seed, the identity block and the
  mismatch rule.

- **#181** — feat(model): validate model output against the canonical wire schema (#181)

  `ReconstructOutput` is now the ninth canonical schema,
  `data/schemas/reconstruct-output.schema.json`, and `ModelReconstructor`
  validates every response against it before parsing: exactly three hypotheses
  (one per variant), 1..20 assumptions, 1..50 claims, 0..20 open questions, caps
  on `title`/`one_liner`/statements/`question`/`variable`, `confidence` and
  `expected_information_gain` in `[0, 1]`. Every object level rejects unknown
  fields, so a root `confidence_basis: "A"` or a per-hypothesis `assumption_ids`
  is a repair-and-retry instead of a silent drop. `ports.ts` now aliases the
  generated schema types, and `develop()` no longer fabricates an
  every-hypothesis-to-every-assumption link.

- **#185** — core: one application service under the CLI and the API

  `packages/core/src/application.ts` now owns the use-case sequence the CLI and the
  API both need: `capture`, `develop`, `answerConstraint`, `decideAssumption(s)`,
  `decideGate(s)`, `compileBrief`, `getIdeaView`, `getBriefView`, `nextQuestion`
  and `counts`, over a structural `ApplicationStore` port and an injectable clock.
  `apps/cli/src/index.ts` and `apps/server/src/index.ts` are shells over it; their
  output and status codes are unchanged, and a missing id or a bad argument now has
  one shape on both surfaces (`ApplicationNotFoundError` → exit 2 / `404`,
  `ApplicationValidationError` → exit 1 / `400` with the same `code`).

  `compileBrief` now runs the deterministic verifier unconditionally: a brief is
  never built from claims the verifier has not just seen, and the caller cannot
  switch that off. `latent brief --verify` is still accepted and no longer changes
  the result.

  `decideGates` forwards `--reason`, so `latent decide <id> --all waive --reason ...`
  keeps working. ADR 0032 records the split; `docs/architecture.md` gains an
  "Application service" subsection.

- **#186** — docs, cli(test): pin the envelope for every command (#186)

  `docs/api.md` described the `--json` contract command by command, and the
  envelope work changed all of them at once, so the document is rewritten around
  the single shape: one table of the commands that answer JSON, the exit-code
  table, and the refusal codes with the exact stderr text each one produces. The
  new tests make that document enforceable rather than descriptive: *every command
  answers the same envelope, and a refusal is one too* walks every row,
  *envelope: every command in HELP is covered* fails when a command ships without
  a pin, and *the `--json` table lists exactly the commands the envelope test pins
  (#280)* fails when the table and the pin set disagree in either direction.

  The twelve `implemented |` pins in the table were re-measured against this head
  (`apps/cli/src/index.ts` 518/573/685/987/994/810/856/752/1005,
  `apps/cli/test/cli.test.ts` 647, `apps/server/test/openapi.test.ts` 150/118);
  against the base this head sits on, `main@d15c374`, all twelve pointed at an
  unrelated line — the nine CLI pins had drifted with the parent,
  `apps/cli/test/cli.test.ts` 496 named an unrelated assertion, and the two
  `apps/server/test/openapi.test.ts` pins (`:108`/`:124`) had been stale since
  `#280`.

- **#186** — cli: one JSON envelope and one exit-code table (#186)

  Output had 19 hand-built payloads and eight `process.exit` numbers guessed from
  the exception type. Every command now answers one success envelope
  (`{ok, command, data}`) and one failure envelope
  (`{ok:false, command, error:{code, message, details?}}` on stderr with an empty
  stdout); the three document commands (`brief`, `spec`, `ledger export`) still
  print their document, and `--json` asks for the envelope instead. The codes map
  to exit statuses through a single `EXIT_BY_CODE` table (`2` not found, `3`
  blocked), so a refusal is `FRAGMENT_IN_USE`, `INVALID_REPLAY_CASE`,
  `CONSTRAINT_BLOCKED`, `SPEC_BLOCKED` or `BRIEF_BLOCKED` instead of a payload
  shaped like a result; `4` and `5` stay documented as planned (#164, #179).
  `HELP` prints the exit-code table, and a stray flag or a bad value is now a
  failure envelope too: `--json` is read from the raw command line before
  parsing, and the envelope names the command even when validation refused
  before dispatch. An unexpected internal fault reports `INTERNAL` (exit 1)
  instead of claiming the caller's command line was wrong. `brief --json` now
  returns the envelope while `brief --format json` still returns the document,
  and `ledger export --format json` is refused (it was read as JSONL).

- **#186** — cli: one parser for `--flag=value`, `--`, `-h` and a global flag before the command (#186)

  `parseArgs` only understood `--key value`: `--format=json` became a flag named
  `format=json`, `--` was swallowed as an empty flag name, `-h` fell into the
  positionals, and `latent --help` — like `latent --json show …` — was "unknown
  command". The parser now splits `--key=value` into a name and a value, treats a
  lone `-` as text, ends flag parsing at `--` (`latent capture -- --json` stores
  the two dashes), maps `-h` to `--help`, and lets the global flags `--json` and
  `--help` stand before the command as well as after it.

  Flag validation moved from the two `audit` commands to one table: `COMMAND_FLAGS`
  names what each command declares, `commandLabel` resolves a grouped command
  (`memory search`), and `validateFlags` refuses anything else with
  `unknown flag: --x`. `latent decide --by model` is now a refusal instead of a
  silently dropped flag; the `hard-gate-human` invariant asserts the refusal and
  then that an accepted decision is still stored as human-decided. `HELP` and
  `docs/api.md` describe the global flags and the `--` terminator, and the
  `owner-scope` invariant's caller line follows the moved `store.searchMemory` call.

  Validation runs before the help return, so `latent --help --nope` and
  `latent -h --nope` now exit 1 with `unknown flag: --nope` instead of printing
  help: an undeclared flag is refused whether or not a command follows it. The
  evidence pins in `docs/api.md` moved with the code that gained the validation
  block.

- **#188** — ui: the claim ledger shows the evidence behind every claim

  `renderLedger()` now answers "why does this claim hold?" instead of counting
  contradictions. Each claim keeps its status stamp and confidence, and gains a
  collapsed `<details>` block with the fields the ledger already recorded:
  `verified_at`, `verifier`, and per source the `url`, `title`, `span`,
  `snapshot_hash`, `kind` and `accessed_at`. A missing field renders as `—`, never
  `undefined`; every contradiction is listed with the same fields instead of
  `N contradiction(s) recorded`. The panel footer reads `N claims · M unknowns`,
  where `M` comes from `brief.unknowns` (`0` plus an empty state when the brief has
  not been compiled). Unsafe URL schemes keep printing a visible `link blocked`
  label and never become an `href`.

  The renderers move to `apps/server/public/lib/render.js` (plain ESM, `doc`
  injected) so `node --test` can call them with a fake document; `app.js` imports
  them and `lib/render.d.ts` types the import for `tsc`. So the new
  `apps/server/test/render.test.ts` can pin XSS and URL-scheme behaviour from
  `#289` without a browser or a new dependency, and `STATIC_ROUTES` serves the
  module at `/assets/lib/render.js`.

- **#216** — release: validate the version before signing, and pin the manual trigger

  `release.yml` now validates the `version` dispatch input in `verify`, using
  `release.py`'s own semantic-version rule, before `sign-tag` imports the key or
  creates a tag: `0.3`, `v0.3.0`, a suffix on a short version or an empty value is
  refused with `VERSION-INVALID` instead of pushing a `v<version>` tag that
  `publish` then refuses. `test_release_version_guard.py` drives the guard, the job
  order and the trigger surface, so adding a `push`/`pull_request` trigger to the
  signing workflow now turns the suite red.

- **#217** — release: verify the signing-key asset is a public key

  `sign-tag` now runs an inline key-export guard (marked BEGIN/END in
  `release.yml`) after exporting the public key. The asset must be exactly one
  armored public key block with no surrounding junk, contain no private key, match
  `RELEASE_GPG_FINGERPRINT`, and carry exactly one UID; a wrong, empty, private or
  multi-UID export fails with a named code (`KEY-EXPORT-*`, including
  `KEY-EXPORT-NO-UID`) instead of shipping any non-empty file.

- **#226** — The review policy now carries an `authors` list of every latent seat address (`<seat>@latent.invalid`), so a seat-authored tip is an admitted identity by the attribution ruling; classification is exact address match, and `nobody@latent.invalid` stays unattributed.

- **#227** — - Add behaviour tests for `release.yml`'s key-cleanup trap and draft refusal: the signing step now runs in its own process group behind stub `git`/`gpg` binaries, so deleting ` TERM INT HUP` or wrapping the refusal in `if false` turns the suite red instead of green.

- **#232** — Document that the review policy's `authors` key means commit authors only: `Written-by:` is free-form seat attribution and is not validated against it at latent, pinned by `test_written_by_contract.py` (#232).

- **#236** — Add `docs/baseline-parity.md`, the eight-axis `main` vs v0.3 evidence matrix (blob shas per file per line, plus the 32-commit reconciliation: 24 feature/test/ci/docs commits and 8 snapshot commits, against 24 PRs) that #151's baseline decision cites (#236).

- **#238** — Pin the shorter-run fence close in `parse_verdict`: dropping `len(run) >= len(fence)` now fails a test instead of silently letting a quoted `Verdict: PASS` score (#238).

- **#239** — Pin the `prior_label` cell escaping in the novelty Markdown table with a regression
  test, so a later refactor cannot drop it silently.

- **#240** — ci(review-gate): a four-space fence opener is code at the margin, content in a list

  `parse_verdict()` accepted any `~~~/``` opener whatever its indent, so a
  top-level four-space fence opened a block that the `#231` close rule could never
  end and a legitimate verdict after it read as `None`. The opener is now measured
  from its container — the innermost open list item's content column, or the
  document margin — with a fence allowed three columns in and anything deeper read
  as an indented code block. The close rule is unchanged.

- **#252** — Record that a merged gate-test fixture is immutable and not a census

  `LESSONS.md` already carries the `#238`/`#252` constraint, added by `#293`
  (`c8a2b6ee`): `test-integrity.sh:2-5` rejects any diff to a base `test_*.py` and
  `gate-tests.sh:15` runs that guard before the gate tests, so a value missing from
  `WRITTEN_BY_SEEN` in `.github/scripts/test_written_by_contract.py:52` cannot be added later. The
  "test fails when a history value is missing" half has no offline source: at
  `afa5af9f` `main`'s 14 `Written-by:` trailer lines span five distinct values,
  including `Latent Dev 2 (HugoXK)` in `139ac87` (#261), and none of them is the
  bare `Latent Dev 2` value (`grep -c '^Written-by: Latent Dev 2$'` → 0), so that
  absence cannot be shown from commit history alone — the complete source is the
  GitHub PR API, which a gate test may not call.

- **#259** — changed: one list declares the JSON Schema construct set closed

  `scripts/generate-schema-types.ts` exported `JsonSchema` with `oneOf`, `anyOf`,
  `allOf`, `if` and `then` deliberately absent, and the same five keys moved into
  an exported `UNSUPPORTED_CONSTRUCTS` that `tsType` uses at runtime. A runtime pin
  and a `@ts-expect-error` type fixture now hold both halves: reading a closed key
  is `TS2339`, a literal carrying one is `TS2353`, and generation still rejects
  each of the five with the same message. No generated output changes.

- **#268** — The review policy records the squash-merge identity in a separate `mergeIdentities` key: `authors` keeps naming one address per seat worktree, GitHub-derived merge authors and GitHub App authors are admitted by shape, and a windowed history test keeps `main` authors inside `authors ∪ mergeIdentities` (#268).

- **#270** — A list-item fence now ends with its container, so a closing keyword outdented past the item's content column is prose again; the one base gate test that pinned the swallow is corrected through a registered, ADR-cited exception instead of by weakening `test-integrity.sh` (#270). The exception registry is hardened: a registration is honoured only when the record is an ADR under `docs/decisions/` that exists at the head, cites the issue and names the corrected test file, the test is not one of the guard's own (`test_gate_*`, `test_test_integrity*`, `test_integrity*`), and the head keeps at least the base's `def test_` and `assert` counts — so a changelog fragment cannot stand in for a decision, a general ADR cannot authorise an unrelated test, and a "correction" cannot rename or delete a method or empty an assertion. The validated list is exposed as `test-integrity.sh --registered-paths`, so `gate-tests.sh` no longer parses the verdict text. ADR 0029 now records that the registry is not an independent approver and that the control is the T2 review plus the ADR.

- **#271** — Fail `ci-ok` when a pull request reports a new CodeQL high or error alert: a
  `codeql-required` job reads the head sha's `CodeQL` check-run (the workflow run can
  be green while the check-run is not), and the aggregate now uses a fixed
  required-job list, so a job deleted from `needs` fails instead of passing.

- **#272** — docs(ledger): scope the ADR 0033 range sentence to what the extractor parses (#272)

  The ADR's range paragraph said a range is judged on neither endpoint, which the
  gate does not do and which the spelled-out spellings contradict. It now states
  the rule the verifier implements: a parsed pair counts only when its unit
  resolves to the claim's base unit, the compact en-dash form leaves its first
  number unread, and an unread numeral fails the span closed only when no counted
  pair contradicted the claim. A13 pins both compact outcomes and the support a
  spelled-out range gives.

- **#277** — docs(api): stop claiming the `--json` table is test-bound in both directions (#277)

  The sentence under the `--json` table said the suite runs "all five rows twice"
  and that the table "cannot drift from the binary in either direction". The suite
  binds one direction only: it runs the four success envelopes (`capture`,
  `develop`, `ledger export`, `constraints`), the blocked `brief`/`spec` exit-3
  form and the missing-id text form. The text and the matching comment in
  `apps/cli/test/cli.test.ts` now say so, and name the remaining failure paths and
  the table's row set as review-checked, with the develop row's biosafety envelope
  named as the one failure path the suite does pin. Making every failure path
  carry one envelope and the documented exit code is `#186`.

- **#280** — test(cli): bind the `--json` table's row set to the test that runs it

  `docs/api.md` says nothing in its `--json` table is aspirational, but only the
  reverse direction was locked: `sed -i '305d' docs/api.md` deleted the
  `latent constraints` row with `pnpm check` still green. The envelope test now
  records each command whose document it pins, and a new check in the same file
  reads the table and fails, naming the row, when one is deleted or a command is
  renamed. The `any command, missing id` row stays required but is never treated
  as a command.

- **#281** — test(cli,server): pin the gate-decision ledger write on both human surfaces

  A gate decision is only auditable if it lands as a `gate.decided` event and
  leaves a pending outbox row; both writes sat behind the CLI and the HTTP surface
  with nothing asserting they happened. The CLI test now decides a gate and reads
  the SQLite ledger directly for exactly one event, its `decided_by: "human"` and
  one outbox row keyed by that event id; the server test asserts one event per
  gate on the idea it decided. Removing either write, or writing a model decider,
  fails.

- **#282** — adapters: expose the prompt as named fields, and preview the exact bytes a send would carry

  `buildPrompt` used to return one concatenated string, so nothing could name the
  sections of a model request or show which bytes came from where. It now exports
  `PROMPT_FIELDS` and `buildPromptLayout`, which return the same text the real
  call sends (`user` stays byte-identical to `messages[1].content`) plus a
  `fields[]` list of `name` / `included` / `bytes` (UTF-8). `ModelReconstructor`
  gains `preview(input, { exclude })`, which builds that layout without sending
  anything, and shares its private-fragment refusal with the real call through one
  helper instead of relying on two paths staying in step. Dropping a field with
  `--exclude` removes its section and its separator, with no blank placeholder.

  The preview cannot bypass the private-fragment refusal: without
  `LATENT_MODEL_SEND_PRIVATE=true` a private fragment fails with
  `PRIVATE_FRAGMENT_BLOCKED` and no payload is printed. Redaction is still #205's
  work; the preview reports `redaction: "not implemented (#205)"` rather than
  implying otherwise.

- **#282** — cli: `develop --preview` shows the exact bytes a model send would carry, and can leave fields out

  `latent develop <fragment-id> --preview` prints the request the reconstructor would
  send, without sending it or writing a row: `provider` (the endpoint host), `model`,
  `system`, `user`, a `fields[]` list of `name` / `included` / `bytes` (UTF-8), and
  `redaction: "not implemented (#205)"`. `user` is produced by the same builder the real
  call uses, so it is byte-identical to `messages[1].content` — the adapter exports
  `buildPrompt`, and the prompt is now assembled from named fields instead of one
  concatenation.

  `--exclude <field>` can be repeated to drop a field (`vertical`, `known_constraints`,
  `unknown_constraints`, `blocking_constraints`, `fragment`, `output_shape`, `rules`)
  from the text; the section and its separator disappear, no blank placeholder is left,
  and the field reports `included: false`. An unknown field name is refused before any
  text is built.

  The preview cannot bypass the private-fragment refusal: without
  `LATENT_MODEL_SEND_PRIVATE=true` a private fragment fails with
  `PRIVATE_FRAGMENT_BLOCKED` (exit 1) and no payload is printed. Redaction is still
  #205's work; the preview reports that honestly rather than implying it.

  It cannot bypass the biosafety screen either. The screen `develop` ran inline is
  now one exported seam, `screenBiosafety` in `packages/core/src/develop.ts`, and
  the preview calls it before it can print a byte: a select-agent, toxin or
  enhancement direction exits `1` with `BIOSAFETY_BLOCKED: <category>` and empty
  stdout, matching `develop`. The preview also takes the same `--bsl <1-4>` input
  through one shared parser, so the two paths cannot judge differently, and
  `--exclude` is refused on the write path instead of being silently ignored.

- **#283** — audit events: a bounded retention window, and a purge that takes each event's outbox row with it

  The retention window is now validated at every entry point. `auditCutoff()` owns the
  whole contract — a positive whole number of days, at most `AUDIT_RETENTION_DAYS_MAX`
  (36500) — and `Store.auditRetention()` calls it, so a window of 36501 or more is
  refused with an `AuditRetentionError` that names the bound, in place of the bare
  `RangeError` the cutoff arithmetic used to throw. 36500 itself stays a usable window.

  `Store.purgeAuditEvents()` deletes the events past the window and the outbox row for
  each, in one transaction. `outbox.id` is the event id and no foreign key cascades, so
  the delivery row is deleted explicitly and `delivered_at` is not consulted: an acked
  row is deleted no less than a pending one, and a payload cannot outlive the event it
  proves. `dryRun` reports the same selection and deletes nothing, and the purge never
  runs on its own. The CLI half (`latent audit purge`) lands separately, so each half is
  revertable on its own.

- **#283** — audit events: a retention window with one definition, and a read-only report

  `latent audit retention` reports the window in force — `LATENT_AUDIT_RETENTION_DAYS`,
  default 90, with `configured` saying whether a human set it — the cutoff that
  window implies, and which event types a purge may ever touch. Reading it deletes
  nothing, and nothing expires on its own: no timer, no startup hook.

  The report's `retained_types` is read from the store's own event types, not from a
  constant: a type on neither list is reported as retained because a purge would never
  select it, and `evidence_types` states the evidence allowlist itself. A window above
  36500 days is rejected where the value enters, instead of surfacing later as a bare
  `RangeError`.

  The destructive half (`latent audit purge`) is not in this change; it lands
  separately so each half is revertable on its own.

- **#284** — docs(api): name the untested `--json` row and widen the biosafety test range (#284)

  The `--json` coverage prose in `docs/api.md` said "a table row naming a command
  the suite does not run" without naming the row. It now names
  `latent brief <idea-id> --format json`, and says which test pins its blocked
  exit-3 form (`apps/cli/test/cli.test.ts` 402-410) and which pins its success
  document (`:183-196`). `brief` verifies the evidence on every invocation, so
  there is no unverified success path. The biosafety test range moves from the
  mid-assertion `:251-295` to the whole test `:251-317`, in both `docs/api.md` and
  the comment above the `--json` contract test. No assertion, CLI or table row
  changes.

- **#285** — docs(security): stop overstating the model opt-in and name the gate write points (#285)

  `docs/security.md` claimed the private-fragment opt-in "covers every provider the
  process talks to"; the retrieval embeddings client is a second outbound client
  that ignores it, so the control is narrowed to what is wired today. The retention
  row no longer calls the 90-day window a default — `#283` proposes it and nothing
  configures it yet. The snapshot sentence now says no app constructs a corpus. The
  R row's second anchor now names the two real `gate.decided` write points:
  `decideGate` and `decideGates` in `packages/core/src/application.ts`. No
  `apps/*` file appends that event.

- **#292** — docs: point the `docs/security.md` anchors and the `--json` coverage prose at the code and tests that actually hold them

  The seven `model-reconstructor.ts`/`verifier.ts` anchors in `docs/security.md`, the three ADR status lines that still said "pending" about merges that had already landed, and the `--json` paragraph that called the `brief --format json` row untested.

- **#343** — docs(security): pin every citation to a symbol and check it in CI (#343)

  `docs/security.md` asks a control to prove itself with a `path:line`, and eleven
  of its seventeen anchors no longer resolved at this base: a line number rots on
  every merge above it, and CI never read the page.

  Every citation is re-pinned at the symbol the sentence names and now carries a
  second inline-code span, a *needle*, that must occur inside the cited range. A
  bare line number cannot prove a sentence; a needle turns a moved symbol into a
  failure instead of a silent lie.

  `scripts/check-doc-anchors.ts` judges in a fixed order (`E-NOFILE`, `E-EOF`,
  `E-NONEEDLE`, `E-NEEDLE`), prints one `::error` annotation per failure on the doc
  line, and exits non-zero. `scripts/doc-anchors.json` is the file list, one page
  today. `pnpm check` and the `node` CI job run the check and a five-fixture
  self-test, so neither the EOF branch nor the no-needle branch can die quietly.
- **#175** — The HTTP embedding provider is now bounded and its failures are typed
  (`EmbeddingError` with a code): a long input fans out into `maxBatch`-sized
  requests, `timeoutMs` covers the response body as well as the headers, a
  transient fault (429, 5xx, network) retries with exponential backoff, honours
  `Retry-After` and yields to an abort during the backoff, and a vector is mapped
  to its input by the provider's `index` rather than by array position. An
  oversized input, a non-string input, a vector whose width disagrees with the
  configured `dimensions`, or an error body is refused instead of silently entering
  the index or the message, and `embed(texts, { signal })` is reachable through
  `EmbeddingProvider`, not only through the concrete class.
- **#356** — retrieval: a capped corpus declares the cap, and an empty answer is not frozen (#356)
  `documentsFromStore()` indexed the newest 200 fragments and said nothing about
  it, so with 201 fragments the oldest — the first row the recency cut drops —
  answered `evidence_sufficiency: "none"` exactly like a store that never held it.
  The builder now reads one past the cap, returns `{documents, truncated}` and
  `buildStoreIndex()` returns `{index, truncated}`. `POST /v1/retrieval/search`
  always answers `corpus_truncated`, `latent search --json` carries it in `data`,
  and the human output prints one warning line before any result when it is true.
  The typed client's `RetrievalEvidence` gains the field in `#363`.
  The server no longer memoizes a `null` index: an empty store used to answer
  `none` for the life of the process, so a fragment captured afterwards was never
  found. Only a built index is cached.
  `latent search --min-score` now accepts digits with an optional fractional part
  in `[0, 1]` and refuses everything else, because `Number("")` is `0` and
  `Number(true)` is `1`: an empty value became "no floor" and a bare flag became
  "floor 1". `docs/retrieval.md` and `docs/api.md` state the cap and the floor
  rule.
- **#340** — cli: an undersupplied command no longer prints `usage:` twice (#340)
  The failure printer writes `${code}: ${message}`, and fifteen message literals
  already began with `usage: `, so a forgotten argument rendered
  `USAGE: usage: latent capture <text>`. The renderer is right; the literals were
  wrong. Each message now names the command once, and the one literal that is
  deliberately prefixed — `PREVIEW_USAGE` — is kept as a continuation line,
  unchanged. A new test pins the whole first stderr line for every command in the
  table, and a source guard keeps the doubled form from returning: the cli may hold
  exactly one `usage: ` literal, that continuation line.
- **#341** — cli: `eval replay --format` refuses a value it cannot render (#341)
  `--format html` printed the JSON envelope and exited `0`: the replay branch
  switched on `md` and sent everything else to `emit()`, so a caller asking for
  HTML silently received JSON. The flag is now checked against `md` and `json`:
  any other value, including an empty one, is `USAGE` with exit `1` and no
  payload. `--format md`, `--format json` and `--json` are unchanged.
  The check guards the rendering choice, not the cost: it runs after the case is
  read and replayed, so a missing or invalid case still reports `NOT_FOUND` or
  `INVALID_REPLAY_CASE` first, and a bogus `--format` on a valid case exits `1`
  with nothing emitted.

### Fixed

- **#135** — fix(brief): escape Markdown cells in the novelty and component tables

  The novelty collision table and the iGEM component table now pass every cell
  value through the shared `escapeMarkdownCell`, so a `|` or a line break in a
  note, label, name or source stays inside its cell instead of splitting the row
  and shifting the following columns.

- **#139** — fix(model): unwrap tilde fences in model replies, one shared helper

  `stripFences()` in the model reconstructor and the verifier's two-sided strip
  read backtick fences only, so a `~~~json … ~~~` reply failed the `develop` job
  and a tilde-fenced verdict was demoted to "model returned invalid JSON". Both
  now call one `stripCodeFences()` helper in core that accepts either fence
  character, requires a close of the same character at least as long as the
  opener, and fails closed instead of partially unwrapping a truncated reply.

- **#140** — - Treat `~~~` fenced blocks as quoted material in the review gate: a PASS inside one no longer scores, and a mixed marker run fails closed.
  - Close a fence only where CommonMark would: same run character, at least the opening length, at most three spaces of indent, and nothing after the run. A four-space- or tab-indented run, or one with trailing text, stays inside the fence and keeps hiding a quoted PASS.

- **#234** — ci(close-record): read a line that opens an HTML block as raw HTML

  `visible_lines()` stripped inline `<!-- ... -->` comments before deciding what a
  line says, so a line that opens an HTML block leaked its tail as Markdown:
  `<!-- x --> Fixes #7` was read as a closer and `hold_unverified()` could label a
  card GitHub never closed. A line starting `<!--` (at most three spaces in) is now
  raw HTML to its `-->` and yields no prose, which also covers `<!-->` and `<!--->`
  (#241), while an unterminated opener still hides the rest of the body.

- **#242** — ci(close-record): bound a fence opener by its container's content column

  `visible_lines()` bounded only the closing run, so a four-space or tab-indented
  line at the margin opened a fence that the close branch could never accept and
  every later `Fixes #N` was swallowed (the `#225` sibling of `#231`). The opener
  is now allowed up to three columns past its container — an open list item's
  content column, or the margin — and the opening column travels with the fence so
  a list-item fence closes at its own column instead of hiding the rest of the
  body. Fail-closed either way: a held card, never an invented record.

- **#248** — ci(review-gate): a list-marker lookalike inside an indented code block no longer scores

  `parse_verdict()` trusted a `-`/`1.` marker at any indent, so an indented code
  block raised the container and a `Verdict:` line under it scored although GitHub
  renders that line as code (a fail-open, #248). A marker now opens an item only
  within three columns of its container, the same allowance the fence opener uses,
  and the close rule is untouched.

- **#266** — fix(compiler): escape a collision's kind and severity cells like every other cell

  The assumption-collision table escaped the assumption id and body but wrote
  `kind` and `severity` raw, so a collision whose kind or severity carried a pipe
  or a newline split the row open: the mechanism row silently became two rows and
  a cell count assertion could not tell them apart. Both cells now go through
  `escapeMarkdownCell()` with the rest of the table, and the new test in
  `packages/core/test/compiler.test.ts` counts the six delimiters of that row.

- **#273** — fixed: a one-line fence carrying a lone CR yields the whole body, not half of it

  `stripCodeFences` read a CR as a line break before it classified the text, so a
  one-line backtick fence that carried a lone CR either failed closed or — when the
  CR sat just before the closer — returned a truncated body (`,"b":2}`) that was
  not even parseable. A one-line backtick fence is now read before the line
  normalisation, where a lone CR is body whitespace; text with a real LF break
  still fails closed, and a one-line tilde fence is still unread.

- **#345** — server: serve the version from `package.json` and align the stale v0.2 labels

  `/healthz` reported the literal `0.2.0-alpha.0` while the tree shipped
  `0.2.0-alpha.1`. The server now reads the root `package.json` version, so a bump
  cannot leave it behind. `packages/client/package.json` and `docs/roadmap.md` were
  the two remaining alpha.0 labels and now match; a workspace matrix test fails when
  any package drifts from the root version.

- **#352** — api: refuse an invalid `limit` or `status` instead of rewriting it

  `GET /v1/fragments` and `GET /v1/ideas` now answer `400 INVALID_QUERY` with
  `details.parameter` naming the offending parameter when `limit` is not an
  integer from 1 to 200 (`0`, `-3`, `2.5`, `201`, `abc`, `2e3`, `+50`, empty) or
  `status` is not one of the nine idea statuses (`bogus`, empty). The published
  contract in `openapi/latent.openapi.json` already declared both domains; the
  handler had been coercing or dropping the value, so `limit=0` answered one item
  and `status=bogus` answered every idea. Absence still means the default, and
  `limit=050` is still 50. Both list routes share one validator, and `status` is
  checked first so `?status=bogus&limit=0` names `status`.

- **#353** — cli: refuse a value flag that arrives without a value

  `--owner`, `--format`, `--reason`, `--depth`, `--bsl` and `--min-score` now exit
  `1` with `USAGE` and `--<flag> needs a value` instead of being parsed as the
  boolean `true` and silently keeping their defaults — which let a bare `--bsl`
  develop at BSL-1. `--depth` is validated as a positive integer where it is used,
  so `abc`, `2.5`, `0` and `-1` refuse instead of widening or clamping the search.
- **#348** — server: `POST /v1/fragments` refuses a `kind` it cannot store (#348)
  The route always captures text, but a present `kind` was dropped on the floor:
  `{kind: "voice"}` returned `201` with `kind: "text"`, so the caller believed a
  voice fragment had been stored. A present value that is not the string `text`
  — another enum value, a number, `null` — is now `400 UNSUPPORTED_KIND`, refused
  before `service.capture`, so a rejected request writes nothing. Absent `kind`
  and `kind: "text"` still return `201`; `privacy` is unchanged. The example in
  `docs/api.md` now says `text` and the Capture section states the refusal. The
  schema enum and the OpenAPI spec are untouched: the enum is #190's target, the
  route was the gap.
- **#371** — release: fold changelog links relative to the repository root
  A fragment lives in `changelog.d/`, so `../docs/x` is correct there, but
  `release.py` copied fragment bodies verbatim into a root-level `CHANGELOG.md`,
  where that link resolves above the repository and the `spec` check rejects it.
  The fold now rebases inline repo-relative links by one level, and the v0.2.0
  section is regenerated from the base fragments through the fixed fold instead of
  a hand edit — the hand edit passed `spec` but failed `gate-tests`, because the
  gate recomputes the same fold.
  The pin is a new test file, `test_release_fold_links.py`: `gate-tests` refuses
  any difference in a base `test_*.py` (that is what stopped the previous head),
  and it runs a new test file at the head by design. No base gate test is touched
  by this pull request.
- **#342** — cli: `confirm --all` refuses an assumption id instead of ignoring it (#342)
  `latent confirm <idea> <id> --all` confirmed every assumption and exited `0`;
  `--all` won and the id was never read, so a caller believing they confirmed one
  assumption had in fact confirmed all of them. The combination is now `USAGE`
  with exit `1`, refused before any write, so the idea's version and every status
  stay as they were. `--all` alone keeps its dry-run warning, and a single id
  still changes only that assumption.
- **#350** — Correct ADR 0030's accept-set ledger: the up list counted multi-line runs of any
  length but single-line ones only at exactly three backticks, so the
  `single-line four-backtick` shape the fence scanner already reads was missing
  from it. The rationale's "single-line fences keep the old reading" is narrowed
  to exactly three backticks, since the old strip could not parse a four-backtick
  single-line shape at all. A characterization test pins both variants; it is green
  at the base tip and asserts present behaviour rather than a regression.

### Security

- **#100** — security: secret scanning runs the default gitleaks ruleset with no allowlist

  `.gitleaks.toml` now contains only `[extend] useDefault = true`. The single-rule,
  single-path exemption from #98 was needed only while the deleted synthetic replay
  fixture at `868fbc3` was reachable from a live branch; every live branch and tag
  is verified not to reach it, and `secret-scan-selftest.sh` now fails if an
  exemption for that path shape is re-added.

- **#125** — publisher: a pinned action SHA is verified against its tag

  `ci-ok-published` now resolves every changed `uses:` tag through the GitHub API
  (`git/ref/tags/{tag}`, following an annotated tag to its commit) and requires the
  resolved commit to be exactly the pinned SHA. A mismatch, an unknown tag or any
  API failure blocks publication, so a 40-hex value alone no longer counts as a
  proven pin.

## [0.2.0-alpha.1] - 2026-11-28

### Added

- **#15** — replay: add the ReplayCase schema, validator and illustrative fixtures

  The blind replay format is defined in `data/schemas/replay-case.schema.json`, with
  temporal-cutoff and seed-leak checks, exactly one required seed candidate and five
  invalid fixtures. `latent eval validate <file>` checks a case.

- **#18** — model: add request-keyed replay fixtures

  `LATENT_MODEL_REPLAY=1` reads a recorded response keyed by model, temperature,
  messages and response_format. A missing fixture is a typed error and no network
  call is made; the record helper redacts private strings before writing.

- **#20** — Generate the TypeScript schema types from `data/schemas/` and fail CI when the
  committed types are stale (`pnpm schema:types` / `pnpm schema:types:check`); no
  runtime behaviour changes.

- **#21** — schema: add a valid and an invalid fixture for every schema

  `packages/core/test/fixtures.test.ts` iterates `data/schemas/*.schema.json` and
  fails when a schema lacks a fixture. The store rejects an invalid write for every
  primitive, and date-time and numeric bounds are tested.

- **#29** — interviewer: free-text, multi-select and other answers

  `QuestionDefinition` gains `kind` and `allowOther`; `answerConstraint` validates
  the answer shape; the CLI and API normalize multi and text answers.

- **#32** — vertical pack: validator and authoring guide

  `validateVerticalPack` checks variables, questions, dependencies, options and
  gates; `assertValidPack` is exercised by the iGEM pack and documented in
  `docs/vertical-pack.md`.

- **#35** — novelty: add the typed novelty graph

  `NoveltyGraph` stores project, part, mechanism, host, readout, substrate,
  evidence and idea nodes with typed edges and neighbor queries.

- **#36** — novelty: canonicalize mechanism, interface, host and readout

  `canonicalize` normalizes the collision tuple and maps a small, explicit set of
  mechanism aliases.

- **#38** — brief: render the collision report

  `collisionReport` distinguishes mechanism, interface and sequence collisions;
  the brief carries them in `collisions` and renders a "Novelty and collisions"
  section.

- **#44** — safety: enforce the BSL and dual-use classifier before any reconstruction

  Every pack now passes the same pre-reconstruction screen (no opt-in bypass). Select
  agents, toxins and enhancement language are refused after NFKC/lowercase/
  homoglyph/punctuation normalisation and an explicit abbreviation and multilingual
  table; a BSL-2 pathogen requires `team_bsl >= 2` from the API/CLI, defaulting to 1.
  The refusal is a typed error (CLI exit 1, API 422) and the audit event records
  category/bsl only.

- **#46** — spec: add an implementation-facing spec compiler

  `compileSpec` emits assumptions, interfaces, data contracts, gate-derived tests,
  milestones and unknowns; it blocks unsupported claims, unknown hard gates and
  open high-risk assumptions. `latent spec` renders Markdown or JSON.

### Changed

- **#38** — Render collision evidence (claims, source and a checked / not_checked status) in
  compiled briefs, and escape Markdown table cells so a pipe or line break cannot
  break or inject a row.

- **#118** — Document the shipped pack-independent biosafety model: the screen runs before
  `reconstruct` for every vertical, has no per-pack opt-in and no automatic
  override, and surfaces as CLI exit 1 / API `422 BIOSAFETY_BLOCKED` with a
  content-free `biosafety.refused` event.

### Fixed

- **#61** — Fix the replay fixture leak: give the illustrative case a neutral `metadata.title`
  and add a regression test that no visible field can recover the hidden seed title.
  Add ADR 0007 for the ReplayCase schema, its migration note and its anti-leakage
  fixture policy.

### Security

- **#94** — security: keep the default gitleaks ruleset active during secret scans

  The repository-root `.gitleaks.toml` now sets `[extend] useDefault = true`, so it can no longer turn `secret-scan` into a no-op; the one exemption is scoped to `generic-api-key` for a single historical replay-fixture path, with its removal condition documented. The scan is pinned to gitleaks 8.30.1 with a checksum, and a regression script proves the exemption does not widen.

- **#95** — Refuse to record a private fragment or an unredacted fixture under the committed
  `data/model-replay/` tree, and keep the replay constructor on the default-deny
  `LATENT_MODEL_SEND_PRIVATE` gate. Remove the committed sample fixture and the
  allowlist-only `.gitleaks.toml`, which disabled the default secret ruleset.

- **#99** — Reject prototype-polluting constraint variable names and replace the quadratic
  baseUrl trailing-slash regex with a linear scan, closing two CodeQL alerts on
  main (remote property injection and polynomial ReDoS).

## [0.2.0-alpha.0] — 2026-11-25

### Added

- pnpm workspace with `packages/core`, `packages/store`, `packages/adapters`,
  `packages/vertical-igem`, `apps/cli` and `apps/server`.
- Core state machine with explicit transitions, blocking assumptions and
  versioned ideas.
- Claim ledger validators: unsupported `verified` claims, grade-C verification,
  numeric claims without a unit, contradictions without a source.
- Gate engine: hard gates require a human to pass or waive; a waiver needs a
  reason; `unknown` and `fail` block promotion.
- Brief compiler with four validators and an explicit "still unknown" section.
- SQLite store (`node:sqlite`) for fragments, ideas, claims, gates, briefs and an
  append-only event log.
- CLI: `capture`, `develop`, `confirm`, `decide`, `brief`, `show`.
- Local Fastify API: fragments, ideas, assumption decisions, gate decisions,
  brief compilation, health and readiness.
- Deterministic `TemplateReconstructor` so the pipeline is testable offline.
- iGEM pack as runtime data: 30 variables, 7 gates, brief template.
- 26 `node:test` tests covering the state machine, ledger, gates, compiler,
  store, adapters, vertical pack, CLI and API.
- CI now runs both the spec checks and the Node typecheck/test suite.
- npm Dependabot is enabled again, with grouped updates.

### Changed

- README status moved from `v0.1 spec` to `v0.2 alpha`, with a runnable quick
  start.

## [0.1.0] — 2026-11-25

### Added

- Product thesis, principles and non-goals (`docs/vision.md`).
- Architecture: state machine, components, ports, trust boundaries, failure modes
  (`docs/architecture.md`).
- Prior-art analysis of the sibling projects and the external landscape, with the
  academic evidence (`docs/prior-art.md`).
- Roadmap with exit criteria and an evaluation plan (`docs/roadmap.md`).
- Security and privacy model, including biosafety and prompt-injection controls
  (`docs/security.md`).
- The iGEM vertical specification (`docs/vertical-igem.md`,
  `verticals/igem/`).
- JSON Schema 2020-12 for Fragment, ConstraintState, Claim, Idea, Gate and Brief
  (`data/schemas/`).
- ADRs: name, stack, evidence ledger, human-in-the-loop, ecosystem
  (`docs/decisions/`).
- Bilingual README, contributing guide, security policy, code of conduct, agent
  rules and lessons.

[Unreleased]: https://github.com/HugoXK/latent/compare/v0.2.0-alpha.0...HEAD
[0.2.0-alpha.0]: https://github.com/HugoXK/latent/releases/tag/v0.2.0-alpha.0
[0.1.0]: https://github.com/HugoXK/latent/releases/tag/v0.1.0
