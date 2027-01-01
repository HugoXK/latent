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

## [0.3.2] - 2027-01-01

### Added

- **#758** — Add a deterministic pre-cutoff replay gate predictor and expose gate agreement counts in `eval replay --cases` and `eval report --suite`.

- **#759** — The replay suite now runs the real collision engine and reports collision availability, precision and recall for the illustrative and registry populations separately.

- **#762** — Resolve every verified claim's source snapshot from the durable store during brief compilation, refusing a missing snapshot with `SNAPSHOT_NOT_FOUND` and preserving `SNAPSHOT_HASH_MISMATCH` for tampered rows.

- **#763** — Record one `resurface.shown` event per item returned by `latent digest` for the digest's ISO week, using the existing stable-id writer so reruns and both output forms stay idempotent.

- **#764** — Add `latent resurface accept|ignore <idea-id>` to record a human weekly resurfacing decision through the existing writer, with an optional `--window` and a `--json` envelope.

- **#769** — Add `latent job list [--status <status>] [--limit N] [--json]` to read the local job queue newest first with the six job statuses.

- **#770** — cli: export an idea as a portable directory package

  `latent export <idea-id> --out <dir>` writes a SHA-256 `manifest.json` with
  `idea.json`, `claims.json`, `gates.json`, and the compiled `brief.md`/`spec.json`
  into an empty directory. A missing or non-empty target is refused before anything
  is written, and `--json` reports the written files.

- **#781** — Server callback endpoint accepts both the current and previous root key during rotation, selected by `x-latent-kid` (#781).

- **#782** — Compile briefs report the existence validator as `pass` or `fail` when an existence provider is injected; the default stays `skipped` and no provider is implied (#782).

- **#783** — Add the Evolver port, its frozen-path guard, and the offline default `NoopEvolver` adapter.

### Changed

- **#158** — Make `promote()` the single core writer of `viable`: `transition()` now refuses a bare move to `viable` unless a revive restores the historical record, and `compileBrief` promotes through the same entry while recording the gate evidence and actor.
  The schema adds only the `promotion` record shape in this slice; the root conditional that makes a bare viable row invalid lands in #158-c.

- **#158** — Expose `promote()` over the API and CLI: `POST /v1/ideas/{id}/promote` and `latent promote <idea-id> [--mode gates|waiver] [--reason "..."]`, plus the client method and OpenAPI path.
  The route takes its actor from the authenticated principal (never a request field), requires the `ideas:write` scope, and maps promotion rule refusals to 422 before the 409 state conflict.
  The root schema condition that makes a bare viable row invalid is still deliberately absent here; it lands in #158-c.

- **#760** — Correct four collision labels whose priors state a different mechanism under #177, so the 36-pair labelled baseline reports 10/10 recall and 0/26 false positives.

### Fixed

- **#771** — Return the documented error envelope for unknown routes, undeclared methods and malformed URLs, naming them `ROUTE_NOT_FOUND` and `INVALID_URL`.

- **#775** — Reject suggestion proposals, lists and decisions whose parent idea is unknown or belongs to another owner, writing no suggestion or audit event.

- **#776** — Scope follow-up writes and due lists to the owning idea: a foreign or missing parent is refused, and `latent followup list` shows only the current principal's due rows.

- **#777** — Delete audit events and their outbox copies by the same selection predicate as `listPurgeable` instead of binding one SQL variable per row, so a backlog above SQLite's variable ceiling completes in one transaction.

- **#790** — Reject blank callback key ids and a previous-only callback root at server boot, naming the invalid inputs, rather than storing an unselectable key or returning 503 from every callback.

- **#791** — Read the author gate tests' review policy from the PR base ref instead of the checked-out head, so a pull request cannot widen its own admitted identities.

- **#792** — Remove every file created by a failed `latent export --out <dir>` before rethrowing the original error, leaving the empty target directory ready for a retry.

## [0.3.1] - 2026-12-25

### Added

- **#709** — Add the library-only ScienceDiscovery literature `SourceAdapter`, with an offline fixture, an opt-in `LATENT_RESEARCH_LIVE=1` live path, bounded HTTPS requests and provenance-preserving typed failures.

- **#712** — Add `latent eval resurfacing [--json]`, a deterministic per-owner weekly-digest acceptance report with a disclosed sample size and a no-silent-edit guard.

- **#714** — Record weekly-digest resurfacing showings and human accept/ignore decisions as owner-scoped, idempotent events, with a deterministic replay count view.

- **#719** — Record one calibration pair per labelled outcome in the durable ledger, keyed by the idea id and using the first answered variable's confidence, so `latent eval calibration` lists owner-scoped pairs.

### Changed

- **#734** — Start with an editable idea and localized examples. Replace browser token entry with GitHub sign-in, personal workspaces and invitation-based teams.

- **#747** — Point the README and roadmap release pointers and the API runtime version example at v0.3.0, published 2026-12-21.

### Fixed

- **#732** — Reject a short-token claim inside a compound numeric value joined by one of the Unicode arithmetic operators U+2062, U+2064, U+22C6 or U+29F8.

- **#738** — Refuse IPv6 literal endpoints that embed a private IPv4 address (IPv4-compatible, NAT64, 6to4 and site-local forms), and refuse a ScienceDiscovery fetch hit whose echoed id differs from the requested candidate.

- **#742** — Refuse the RFC 8215 local-use NAT64 `64:ff9b:1::/48` and Teredo `2001::/32` IPv6 literal endpoints, extending the existing private-embedding guard.

- **#743** — Make the outcome row and its calibration pair one store transaction: a failed append leaves neither row and releases the idempotency key, and a same-key retry writes exactly one outcome and one pair.

- **#745** — Make the idempotency completion and the durable rows one store transaction on the outcome, fragment and idea routes: a completion throw rolls the rows back, releases the key, and a same-key retry is a fresh attempt.

- **#750** — Reject a thenable returned by `DevelopOptions.afterWrites` before the store transaction commits, so a failed develop leaves no idea, claims, gates or events behind.

### Security

- **#663** — Require a signed owner-approval nonce bound to the head SHA, pull request number and monotonic counter once the base policy configures a key; until then the existing login rule and the Chief-delegated interim row remain.

## [0.3.0] - 2026-12-21

### Added

- **#55** — runtime: incubation is scheduled through the AgentRuntime port

  `createApplication` accepts an optional `runtime` and exposes
  `startIncubation(ideaId)`. It schedules one `incubate` job scoped to the idea
  (`seed`, `since` at the injected clock), writes exactly one `job.scheduled`
  event only after the runtime accepts it, and rejects with the runtime error and
  no event when it refuses. A core without a runtime fails closed with
  `RUNTIME_UNAVAILABLE` rather than reporting a local job that was never queued.

- **#170** — `GET /v1/fragments` and `GET /v1/ideas` return a real `next_cursor` (base64url of
    the last row's sort position and id) and answer `400 INVALID_QUERY` for a cursor
    that does not decode; the public routes are limited to 60 requests a minute per
    address (`429 RATE_LIMITED` with `Retry-After`); `/readyz` caches its counts for
    one second and answers `503 NOT_READY` when the store cannot be read.

- **#183** — `POST /v1/jobs/callback` accepts a signed runtime callback and finishes the job
    exactly once: the signature is verified over the raw bytes with the shipped
    `verifyJobCallback`, and a replayed nonce is refused with `409 CALLBACK_REPLAYED`
    by a primary key (`callback_nonces`), not by a process-local set that a restart
    forgets. A server without `LATENT_CALLBACK_SECRET` answers `503` instead of
    accepting an unverified callback.

- **#189** — cli: `latent interview` asks the remaining questions in one sitting

  `latent interview <idea-id>` walks the questions `latent ask` would return, in
  gain order, and persists each answer through `answerConstraint` as it is typed,
  so an interrupt or `q` keeps everything already given. The prompt shows the
  position (`[2/5]`) and the input hint for the kind; a refused answer prints why
  and re-asks the same question without advancing. With nothing left it prints
  `interview complete: 0 questions remaining` and exits 0; outside a TTY an open
  interview refuses with `NEEDS_TTY` instead of hanging on a prompt nobody can
  answer. Under `--json` the prompts and progress lines go to stderr and stdout
  carries one document, `{idea_id, remaining, complete}`, where `remaining`
  counts the questions that can still be asked and is `0` when `complete`
  is `true`.

  The server's interview page grows the matching `boolean` and `number` controls,
  with the same refusal-not-clamping rule as the CLI.

- **#189** — core: `boolean` and `number` question kinds

  Packs can now declare `boolean` and `number` questions. A boolean answer must
  be a real boolean and a number answer a finite number; `number` may declare
  `min`/`max`, which are inclusive and enforced by refusal, never by clamping.
  Bounds on any other kind, or an inverted, non-finite or `null` range, fail at pack
  load: a declared bound is a number, never "absent", so `"max": null` is refused
  instead of becoming an unbounded or zero bound.
  Both kinds stay askable through `questionInformationGain`, so a question with no
  option distribution is not starved.

- **#190** — Capture accepts the five schema kinds: `--kind voice|image|link|sketch`, local
  transcription or OCR through an installed whisper.cpp/tesseract binary, the
  media's sha256 and the transcriber's version recorded as provenance, an
  explicit `--privacy`/`--source`, and content-addressed retention that
  `latent memory delete` removes with the fragment.

- **#199** — added: `latent digest [--json]` exposes the resurfacing ranker

  `latent digest [--json]` ranks the ideas that still have something open and
  prints, per idea, the score and the ranker's own one-sentence reason, most
  urgent first. `--json` answers the same `{ok, command, data}` envelope as every
  other command, with `data: {items, generated_at}`. `LATENT_NOW` pins the clock
  used for both `generated_at` and the score, so a test or a dry run is
  reproducible. `LATENT_DIGEST_FREQUENCY=off` empties the list with exit `0` and
  keeps `generated_at`; any other value is refused by name as `INVALID_FREQUENCY`
  (exit `1`) instead of being silently ignored. An empty pool prints
  `No ideas need attention right now` rather than an empty table. Scheduling,
  delivery, opt-out and the useful/not-useful signal stay out of this change.

- **#200** — feat(core): an opt-in taste model over explicit keep/edit/delete signals

  `latent taste show` answers the four fixed features (`evidence`, `specificity`,
  `hedging`, `brevity`) with their learned weights and the sample count, and
  `latent taste clear|enable|disable` moves the baseline, or switches learning off
  (`#200`). The CLI surface for these commands lands with `#608`; this change ships
  the core model. Learning reads only the `reconstruction.kept|edited|deleted` events
  `#194` already records; weights are a pure function of those rows, so the same
  signals learn the same numbers twice and a cold start is a declared policy
  (`0.5`, reason `cold-start default`) rather than a guess. `accept` is not a taste
  signal: it converts the variant into the idea. With no signal every weight is
  `0`; with `LATENT_TASTE=off` or `latent taste disable`, `explain()` returns
  `{disabled: true}` and the next decision writes no `taste.learned` row, so the
  opt-out is observable. Preferences use the existing `events` append path — no new
  table, and `data/schemas/` is unchanged. ADR
  `docs/decisions/0038-taste-model.md` states the signal, the feature set, the
  disable semantics and the deletion boundary.

- **#205** — `latent ops slo [--url <base-url>] [--json]` scrapes `/metrics` and prints availability,
    the error rate, p95 and the day's model spend against their targets;
    `docs/ops/slo.md` states the targets, the `null` semantics and what the numbers
    do not cover.

- **#206** — A migration can no longer lose data: the store copies the database next to itself and verifies the copy (`PRAGMA integrity_check`) before the first migration runs, restores that copy and releases the handle when a step or the version backfill throws, and refuses to open a database whose `PRAGMA user_version` is ahead of this build (`SchemaVersionError`, code `SCHEMA_VERSION_AHEAD`) instead of reading a shape it does not know. A store that is already current still opens without copying.

- **#207** — The release SBOM now carries what makes it checkable: a hash per component from
    `pnpm-lock.yaml`, a license per component from the installed `node_modules`, and
    the dependency edges from the pnpm tree. `sbom.py --verify` refuses a document
    with a malformed purl, a missing hash or license, or an edge to an absent
    component, and `release.yml` runs it before attesting. Releases also publish
    `SHA256SUMS` for the archive and the SBOM, and the attestation covers both
    subjects instead of only the tarball. (#207)

- **#262** — api: restore four of the five operations `#134` trimmed from `@latent/client` and
    `openapi/latent.openapi.json`: `GET /v1/priors` (pooled priors from realised
    outcomes), `GET /v1/calibration` (Brier, bins, Wilson intervals), and
    `POST`/`GET /v1/ideas/{id}/outcome` (append-only capture and history, with
    `Idempotency-Key` replay and a `supersedes` chain). `components.schemas.Outcome`
    is now a `$ref` to `data/schemas/outcome.schema.json`. `constraints/undo` stays
    out: the tree has no constraint-undo write path, and a stub route is not a
    delivery (`#262`). `decided_at` is refused unless it is ISO 8601, and a refusal
    from the canonical schema answers `400`, not `500`.

- **#503** — ui: name the compiler's refusals before Compile, and date a compiled brief

  `GET /v1/ideas/{id}` now carries a read-only `readiness` projection with an
  ordered blocker list and the blocking questions. The console renders it in the
  idea header and the brief tab; each blocker links to the margin, ledger, gate
  stack or exposures. A compiled brief warns when a later version, gate decision or
  claim verification made it older than the record. The hypothesis confidence bar
  now keys its width on `data-fill` instead of a `style` attribute, which
  `style-src 'self'` blocks.

  The projection reads the same predicates as `compileBrief` and changes neither
  the compiler nor the promotion rule; compiling still re-verifies the claims and
  its refusal remains the authority.

- **#509** — One store now holds four vertical packs (iGEM, research, startup, grant), and the console is rebuilt as a darkroom workbench: a contact-sheet rail, one stage, and an at-a-glance inspector, with pack-aware questions, gates, Interview and Plan tabs plus an iGEM component planner. The chrome is fully bilingual and the language choice sets `<html lang>`; system, light and dark themes persist and are applied before first paint, and generated prose stays in the fragment's language. The offline template reconstructor is pack-aware, so a research, startup or grant idea does not inherit iGEM's BSL/DBTL assumptions. A non-loopback bind refuses to start without a bearer token and a Host allowlist, and the image now runs the compiled server with a healthcheck instead of a store smoke test.

- **#573** — `latent source fetch <idea-id> <claim-id> --query <text>` searches one
    `SourceAdapter`, stores the fetched bytes as a content-addressed snapshot and
    attaches a verbatim supporting span through the existing promotion rule. The
    default `fixture` adapter is offline; `--adapter crossref` is the one live path
    and fails closed on a network or parse error. `--cutoff <iso>` refuses a source
    published after the bound with `SOURCE_AFTER_CUTOFF` and writes nothing; a
    source with no publication date cannot pass a cutoff. A stored source now
    records its `license` and `published_at`, both optional in
    `claim.schema.json`.

- **#574** — feat(cli): expose the expert-panel kit as `latent eval panel export|score`

  `latent eval panel export` writes a reproducible run record and de-identified
  cards from a replay suite, excluding illustrative cases and recording why;
  `latent eval panel score` validates a §5 score sheet and reports agreement with a
  Wilson interval, every disagreement and the arbitration outcome. A malformed
  sheet is `INVALID_PANEL_SCORE` (exit 1); a low agreement is still exit 0 because
  the report measures, it does not gate.

- **#574** — feat(eval): ship the expert-panel kit

  `latent eval panel export` writes a reproducible run record and de-identified
  cards from a replay suite, excluding illustrative cases and recording why.
  `latent eval panel score` validates a §5 score sheet and reports agreement with a
  Wilson interval, every disagreement and the arbitration outcome. No panel has
  been run; the protocol's `Not run` status stands.

- **#575** — feat(api): add a read-only jobs view

  `GET /v1/jobs` pages the queue newest-first with a stable `(updated_at, id)`
  cursor, `?status=` and a clamped `?limit=`; `GET /v1/jobs/:id` reads one job.
  Both require `jobs:read`. No create, start or cancel route: the runner is #577.

- **#576** — feat(core): add a deterministic red-team critic as a suggestion producer

  `redTeamFindings` reads an idea, its claims, gates and constraint state and names
  the risks, falsifiers and counterexamples a reviewer would ask about:
  unconfirmed or unaudited assumptions, undecided and failed gates, hard gates
  passed without a human, unverified or contradicted claims, high-confidence
  hypotheses with no claim, assumptions that share one evidence record, and
  unanswered blocking constraints. `proposeRedTeam` writes them through
  `SuggestionBook` as `proposed` only; a re-run skips what is still open.

  `latent redteam <idea-id>` runs it with no model or network; `latent suggestions`
  lists the rows and `latent suggestions decide` is the human decision. `--model`
  is refused as `MODEL_UNAVAILABLE` until a model port is wired.

- **#577** — A job runner in `apps/server` that turns a queued row into a runtime call when
  `LATENT_JOB_RUNNER=1`: it reclaims stale `running` jobs on start, claims one job
  per tick, checks the `job_budget` ledger before the runtime is called, re-queues a
  transport failure through the existing `scheduleRetry()` backoff (dead letter when
  attempts run out), heartbeats a submitted job so a slow runtime is not swept up as
  dead, refuses a claim while `LATENT_MAX_OPEN_JOBS` jobs are already running (a logged reason, not a silent skip), and stops
  between jobs on SIGTERM. Completion stays with the signed callback route; the
  runner applies no result, and `docs/decisions/0095-job-runner.md` says why.

- **#579** — feat(store,cli): prove a backup restores with `latent ops restore-drill`

  `restoreDrill` copies a backup to a temporary directory, opens that copy through
  the real store (KEK and migration runner included), compares every table's row
  count and `PRAGMA user_version`, reads one idea with its claims and events, and
  removes the copy in a `finally`. Corrupt, future-schema and wrong-key backups
  refuse with `BACKUP_INTEGRITY_FAILED`, `BACKUP_SCHEMA_TOO_NEW` and
  `ENC_KEY_MISMATCH`; a missing path is `BACKUP_NOT_FOUND`. Neither input is opened
  in place, so no `-shm`/`-wal` is created beside `--db` or `--backup` and either
  file on read-only media still drills; the source is never written.

- **#665** — The console now says what produced a reading and can attach real evidence.

  - `GET /v1/runtime` reports the active engine (`template`, `model` or `custom`),
    the configured model name, whether a model engine is replaying recorded
    responses and whether the output is scaffolding. It never returns a key or a
    provider base URL.
  - When the template or a replay model engine is active the console shows a
    persistent notice and a badge on the exposures block, and renders placeholder
    labels instead of confidence bars: template text and replay responses are
    scaffolding, not a live model reading.
  - Each claim in the ledger has an “Add a source” form (kind, URL, title, exact
    span). Submitting calls `POST /v1/ideas/{id}/claims/{claimId}/sources` and
    shows the promotion outcome, its reason and the claim it concerns. “Re-check
    sources” calls `/verify`.
  - Storing a bearer token re-reads the runtime and the workspace instead of
    leaving the first-paint 401s on screen.

- **#710** — Add an owner-scoped, append-only `calibration_records` ledger for `Calibrator` pairs; `latent eval calibration` now builds its report from those stored pairs (#710).

- **#711** — Add `latent memory import <file> [--owner <id>]` to restore an owner's memory edges from an export in one transaction, with per-edge `imported`/`skipped`/`conflicts` counts and pre-write validation (#711).

### Changed

- **#16** — eval: run a whole replay suite and write the aggregate report

  `latent eval replay --cases <dir>` replays every `*.json` case in a directory,
  writes `{generated_at, suite, cases, misses, totals}` to `--out` (default
  `data/runtime/replay-report.json`) and prints `cases:`/`passed:`/`failed:`.
  Every case carries `case_id` and `passed`, and every failure names its axis,
  expected value and actual value in `misses[]` — there is no average that can
  hide one. One invalid case fails the whole run with its `case_id` and the reason
  (`code at path: message`) instead of being skipped, and a suite with
  `totals.failed > 0` exits `1` on both the text and `--format md` paths, so
  `pnpm eval:replay` is a gate rather than a status line. `--out` without
  `--cases` is a usage refusal. `pnpm eval:replay` runs the shipped fixture directory; the
  single-file form is unchanged.

- **#26** — **ledger:** `Application.recheckClaimSources` compares a re-fetched source
    set with the snapshot a claim was verified against. A changed span or
    snapshot re-runs the existing verifier; a claim it no longer supports is
    demoted to `unsupported`, and the previous status and snapshot stay readable
    in exactly one `claim.demoted` event (or `claim.reverified` when the status is
    unchanged). An unchanged set writes nothing and verifies nothing. No schema
    change, no background fetcher and no new verifier (ADR 0089, #26). The write
    is guarded the same way `attachClaimSource` and `rejudgeClaim` are: the row is
    compared inside the transaction and re-judged when another writer moved it
    while the verifier ran, so a source attached in that window is kept instead of
    being overwritten, and a claim that keeps moving is refused with `CLAIM_BUSY`.

- **#28** — interviewer: answer priors now come from realised outcomes

  `latent ask` used to print the declared igem option priors for every question,
  because `questionPriors()` had no production caller. The constraint view now
  carries `priors`, computed from every `outcome` row that has a realised result,
  joined to that idea's stored constraint state. Below five samples the prior stays
  uniform and reports its sample count; at the threshold the add-one smoothed
  empirical distribution replaces the declared value. An idea without a realised
  outcome contributes nothing, and a correction contributes one observation, not
  two.

- **#152** — ci: the `node` job runs `pnpm check` — the command a developer runs — instead of
    repeating `pnpm typecheck` and `pnpm test` as two steps, so a gate added inside
    `pnpm check` reaches CI by construction. The same job now runs on
    `ubuntu-latest` and `macos-latest` (Node `22.x`, `fail-fast: false`); `spec`,
    `gate-tests`, `codeql` and `ci-ok` stay on one OS, and the required job ids in
    `.github/scripts/ci_ok.py` are unchanged.

- **#157** — `.github/scripts/pr_lint.py` now reads the checked tier and requires exactly one:
    more than one checked box fails, so a `T0` box cannot hide a `T3` declaration.
    A T2/T3 body needs an `- ADR: docs/decisions/NNNN-<slug>.md` line whose file is
    on the base branch or in the pull request, and a T3 body needs an
    `- Owner approval: <comment id> at <ISO timestamp>` line. `.github/scripts/test_pr_lint.py`
    covers the rejected and accepted bodies. (#157)
  - Rollout: `#460`, `#452` and `#454` were opened before this rule and carry
    neither line. Their `pr-lint` runs at the current head stay green; the next push
    to any of them needs the two lines in its body, so add them before pushing.

- **#164** — Require a bearer token on every `/v1` route: resolve it to a principal, enforce
  the route's exact-segment scope, store only salted verifiers with rotation and
  revocation, rate-limit failed attempts, and refuse to start without a token or an
  explicit, audited `LATENT_AUTH=off` opt-out. `latent token list`/`revoke` let an
  owner enumerate and retire a credential by id without handling the secret.

- **#165** — The store now scopes tenant content by owner: `fragments`, `ideas`, `claims`,
    `gates`, `briefs`, `constraint_states`, `events` and `snapshots` carry an
    `owner_id` column (existing rows backfill to `local`), and a read, list,
    search or delete without an owner is an error rather than an answer for every
    tenant (#165, group G1). `snapshots` stays content-addressed by sha256 —
    one public document, one row — and that exception is recorded in ADR 0092.

- **#166** — A gate decision now records the principal that made it: `createApplication`
    resolves `{id, kind}` from the deployment instead of writing `decided_by`
    as the literal `human`, and the gate engine refuses a non-human pass on a
    hard gate or a non-human waiver with `HUMAN_REQUIRED` (`403`; CLI exit `3`).
    A waiver additionally needs a reason and the id of the human approval that
    authorised it — missing either is `APPROVAL_REQUIRED` (`400`; CLI `--approval-id`).
    The `gate.decided` event carries `principal_id`, `principal_kind`,
    `approval_id`, `gate_id`, `status` and `reason` (#166, ADR 0064). The stored
    `decided_by` enum is unchanged: agent maps to `model`, service to `rule`.

- **#167** — Biosafety is now one admission gate on every science entry point: capture,
    idea creation, brief compilation, constraint answers and the CLI `capture`
    command all call `assertAdmission`, so a refused direction never becomes a
    fragment and the matched text is never echoed. Refusals carry
    `policy_version` (`2026.1`), and the CLI exits `3` for a refusal (#167,
    ADR 0063). `LATENT_BIOSAFETY=off` is human-only and writes a
    `biosafety.override` audit event; an agent or service principal gets
    `HUMAN_REQUIRED`.

- **#168** — The store now encrypts the free-text payload columns at rest with AES-256-GCM
    under a per-database DEK, wrapped by a KEK from `LATENT_STORE_KEK` or a 0600
    `LATENT_STORE_KEK_FILE`. A database that contains ciphertext refuses to open
    without the key (`ENC_KEY_MISSING`), a tampered row throws `DECRYPT_FAILED`,
    and `rotateKey()` rewraps the DEK without rewriting rows (#168, ADR 0093).
    Existing plaintext rows stay readable and are sealed when rewritten; the
    version-history body and the compiled brief/spec bodies are recorded as the
    documented boundary.

- **#169** — ### The API refuses in one shape

  Every refusal from the local API now returns `{ "error": { "code", "message",
  "details" } }`. Malformed JSON, an unsupported media type and an oversized body
  used to surface as Fastify's own text or a bare 500; they are `MALFORMED_JSON`,
  `UNSUPPORTED_MEDIA_TYPE` and `PAYLOAD_TOO_LARGE` now. Body schemas mean a
  wrong-typed field is a 400 naming the path instead of an exception from inside a
  handler, with `coerceTypes` off so a `true` is not quietly turned into `1`. A 4xx a
  handler throws keeps its status and its words instead of being rewritten to `500
  INTERNAL`.

  A handler that outlives its deadline is answered with `408 REQUEST_TIMEOUT` rather
  than holding the socket, and `SIGTERM`/`SIGINT` close the listener, let the
  in-flight request finish, close the store and exit 0 (`#169`).

  `docs/api.md` splits the table in two: transport refusals (the codes above) and
  application refusals (named by the handler that knows the resource), each with the
  status it answers. Three refusals still leave through Fastify's own body and the
  document says so: an unknown route and an undeclared method are its default `404`,
  and a malformed URL is `400 FST_ERR_BAD_URL`. `409 IDEMPOTENCY_CONFLICT` is not
  one of them — it is an ordinary envelope refusal of the idempotency key (`#170`).

- **#170** — `POST /v1/fragments` and `POST /v1/ideas` honour `Idempotency-Key` scoped to its
    route: a retry replays the first response, a different body under the same key
    is `409 IDEMPOTENCY_CONFLICT`, no header behaves as before.

- **#171** — retrieval: `PersistentRetrievalIndex` stores the corpus, its vectors and an
    FTS5 candidate table in one SQLite file, so a reopened index does not embed the
    corpus again; `upsert` embeds only documents whose content hash changed,
    `delete` keeps the three tables in step, and a format-version mismatch rebuilds
    while structural damage fails closed as `IndexCorruptError`. The ranking is the
    existing `LocalRetrievalIndex` via `fromStored`, and `EmbeddingProvider` gains
    an optional `embedQuery`. See ADR 0055.

- **#177** — **novelty:** a missing tuple field is `unknown`, not equality: a complete candidate is no longer blocked by a prior that omits `host` (or any core axis), and `matched` now says "the prior carries the mechanism" while `blocks` says "this hit blocks". Every typed node kind (`part`, `mechanism`, `host`, `readout`, `substrate`, `project`) is compared, BLAST hits reach `sequence_collisions` through normalised sequences, each hit carries `{prior_id, snapshot_hash?, span?}` evidence (or `unverified: true`), and collision tables escape Markdown cells. New CLI: `latent novelty check <candidate.json> [--prior <file>] [--blast <tabular>]`. See ADR 0047. (#177)

- **#180** — adapters: pin the provider identity and seed in replay fixtures

  A model replay fixture now records `provider: {name, base_url_host, model, temperature, seed}`, compared field by field, so a replay against a different endpoint, model or sampling seed fails with `MODEL_REPLAY_MISMATCH` naming the fields that differ instead of passing on matching output text. `model_usage` gains `provider_host`, defaulted to `unknown` for rows written before the column, and `seed`, left `NULL` there — a `NULL` seed means "not recorded", not "unpinned on purpose", and the stored identity keeps the host only — no full URL, query string or key.

- **#182** — `packages/core`: verification can run as an ensemble
    (`verifier-ensemble-v1`); a dissenting or throwing signal is unsupported with an
    explicit reason instead of a silent pass. Source spans enter the model prompt as
    JSON capped at 4000 bytes. (#182)

- **#184** — store: a `jobs` table with a real state machine — `queued|running|paused|done|failed|cancelled`,
    illegal edges refused as `JOB_INVALID_TRANSITION`, `(kind, key)` idempotency
    held only while the job is open, `reclaimStaleJobs(now)` moving a crashed
    `running` row to `paused` with its checkpoint and an incremented `attempts`,
    `resumeJob`, `cancelJob` and `openJobCount`, plus `touchJob(id)` — the
    heartbeat the sweep reads, so a long-running job is not mistaken for a dead
    one. See ADR 0052; the sweep's caller
    and the open-job cap arrive with #187/#197.

- **#187** — **`latent list` gets you back in without remembering an id.** `list ideas` and
    `list fragments` print the newest first (default 20, `--limit` 1..200); `--json`
    returns `{items}` in the usual envelope, and an empty database says `no ideas`
    rather than exiting 1. An unknown subject or an out-of-range `--limit` is a
    refusal, and `latent decide`'s unknown-gate path is now pinned by a test:
    exit 2 `NOT_FOUND`, with no `gate.decided` event written. `latent status <id>`
    answers one line — status, open assumptions, blocking gates, spend — or the full
    object with `--json`; the spend figure is the recorded model spend for the whole
    database and says so, because usage rows carry a job id and not an idea id.
    `latent export <id> [--format md|json|html] [-o file]` writes the package —
    `--json` wraps it in the envelope, `--format json` prints it, `md`/`html` render
    the brief, `-o -` is stdout and `-o file` keeps stdout clean. A brief that cannot
    compile is reported as `brief_error` instead of being omitted, and a document
    export without a brief is `NO_BRIEF`, exit `2`, with the next command named.
    `latent verify <id>` re-checks the ledger without compiling a brief and prints
    the five status counts; an unsupported or contradicted claim exits `3`, the same
    refusal `brief` gives. The write is guarded like the other claim writers
    (`#546`): a claim another writer moved while the verifier ran is verified again
    instead of being overwritten, a ledger that keeps moving is refused with
    `CLAIM_BUSY`, and the reported `changed` list holds only what the verify itself
    moved. (#187).

- **#191** — brief: compiling the same idea twice used to replace the document a person had
    just read, with no way back. Every compile now appends to a version history
    (`brief_versions`, `spec_versions`), `latent brief undo <idea-id> [--to <n>]`
    appends the target version as the new current one, and `diffBriefVersions` names
    what changed between two versions — including a collision whose severity dropped,
    which the existing diff could not see. `spec.schema.json` makes the spec output
    validate like every other primitive.
    See ADR 0059 (`docs/decisions/0059-spec-schema-contract.md`).

- **#192** — `latent eval report --suite <dir> [--format json|md]` summarises a replay suite
    as `agreement` with its Wilson 95% interval (`wilson: {point, low, high}`), the
    per-case `disagreements` with both sides and the reason, and an `illustrative`
    count — reusing `wilsonInterval()` from `packages/core/src/calibration.ts` rather
    than a second copy of the formula. `#192` AC4; the report is not a gate and exits
    `0` with disagreements.

- **#192** — A replay case can now name the public page it was reconstructed from
    (`metadata.url`) and what kind of record that is (`metadata.source_grade`:
    `registry`, `team-wiki` or `publication`). Both are optional, so the four
    illustrative cases and every stored case stay valid; wrong values are refused.
    ADR 0067 records the schema change.
  - The replay suite is now twenty cases: the four illustrative ones plus sixteen
    built from published iGEM Registry records (`registry.igem.org/part/<slug>`,
    read through `api.registry.igem.org/v1/parts`). Each case pins `owner`,
    `license`, `temporal_cutoff`, `source_grade` and a `url` on an allowed host, and
    states in `outcome.notes` which sentence came from the record and which is the
    authored incompleteness. `parts.igem.org` still answers a human-verification
    challenge, so nothing quotes a page that could not be read.

- **#192** — eval: `docs/eval/expert-panel.md` now records where the twenty cases come from
    and what that bounds — sixteen are built from registry **part** records cited
    in `metadata.url`, so panel agreement measures reconstruction from a documented
    device and not agreement with a jamboree result. The same section names the
    three fields a reader would otherwise misread: `owner` is the authoring seat,
    `license` is `null` because the registry publishes no per-part licence, and
    `village` is `"unstated"`. The section that called `latent eval report`
    unshipped now documents the shipped command and states plainly that it prints
    reconstruction agreement (pass rate with a Wilson interval), not a panel's
    numbers. No agreement number is asserted anywhere in it.

- **#192** — eval: added `docs/eval/expert-panel.md`, a blind two-reviewer protocol for the
    v0.3 exit criterion, with the five-level rubric, disagreement arbitration, the
    JSONL record format, the Wilson 95 % rule for agreement and a blank score
    sheet. ADR 0058 records why agreement is measured on non-illustrative cases
    and why the 20-case corpus is not reconstructed data. No panel was run; the
    document reports no agreement number of its own.

- **#193** — **eval:** `latent eval collisions --labels <file> [--cases <dir>]`
    runs the product's `collisionReport` over the replay prior art and reports
    recall, false-positive rate, Wilson intervals, the unchecked share and every
    misclassified pair with its evidence. The checked denominator excludes a
    prior the adapter never examined. Baseline on the 36 labelled pairs:
    recall `0.714` (95% `0.454–0.883`), false-positive rate `0` (`0–0.149`),
    unchecked `0`, four ambitious candidates whose interface collision the
    engine misses. `docs/eval/collision.md` records the command and the numbers;
    a malformed or fabricated label file is `INVALID_LABELS`, exit `1` (#193).

- **#194** — eval: measure reconstruction by what people did with it

  - `reconstruction.shown` is written by `develop` when the variants are handed over,
    and `reconstruction.accepted|edited|kept|deleted` by the new
    `latent variant accept|edit|keep|delete <idea-id> <variant> [--diff-size N]`
    command — one decision, one event, refused when the variant is not one of the idea's hypotheses.
  - `latent eval reconstruction [--days 7] [--json]` reports `accept_rate` and
    `keep_rate` over the variants shown (not over accepts), with `sample_size`,
    `mean_edit_size` and a `bias_note`; a sample under 30 sets `low_sample` and says
    `样本不足，仅作方向参考` in the text report.
  - Decisions are paired by `reconstruction_id` and only the latest one counts, so a
    retried command cannot push a rate above 1 and a changed mind is one decision
    rather than two; `--days` accepts only a canonical positive whole number.
  - `docs/eval/reconstruction.md` defines the events, the window boundaries and the
    known biases, and records why `confirm`/`decide` are not instrumented.

- **#195** — eval: three near-copy variants are now refused instead of compiled.
    `variantDistance`/`setDiversity` measure the smallest pairwise lexical
    distance between a brief's hypotheses (normalised content-token Jaccard and
    overlap plus structural agreement), `compileBrief` writes
    `diversity: {score, floor, pass}` and throws `DIVERSITY_TOO_LOW` below the
    `0.25` floor, and `POST /v1/ideas` answers `422` with the score instead of
    storing an idea whose three options are one option. Byte-level repeats
    (`< 0.05`) report `DUPLICATE_VARIANTS`. The detector is lexical: semantic
    paraphrases whose content vocabulary is replaced are deliberately out of
    scope and documented as follow-up. Two terse statements whose tokens are all
    short or stop words (`Use AI`, `Use ML`) compare as text rather than as empty
    sets. The brief schema gains an optional `diversity` object with no migration:
    a brief written before the field still validates. ADR 0060 records the
    decisions.

- **#196** — eval: `latent eval calibration --format json|md` reports whether the published
    confidence matched what happened — observations deduped to the first decision
    per answered variable, backdated rows excluded and counted, Wilson 95 %
    intervals per bin with a `low_sample` flag under five, and a Brier score. The
    confidence comes from `ConstraintVariable.confidence`, since the outcome row
    has none; see ADR 0051 for the two conventions that differ from `priors.ts`.

- **#197** — store: a worker can now take a job, and a job can now run out of money. New
    `claimNextJob()/completeJob()/failJob()` claim the oldest queued row in a single
    `UPDATE … RETURNING` statement, so two connections on one database cannot both
    take it — the case a read-then-write passes and this one does not. `paused` rows
    are never claimed: after a crash they stay parked until `resumeJob()`.
  - store: new `job_budget` ledger with a closed unit set (`credits`, `tokens`,
    `CNY`) and `CHECK` constraints behind `setJobBudget()`. `spendJobBudget()`
    refuses an overrun *before* the caller spends, fails the job, and writes
    `job.budget_exhausted` in the same transaction, so a job cannot run out of
    budget without the user being told.
  - store: a transient failure now waits instead of spinning. `scheduleRetry()`
    re-queues with a doubling delay (`baseDelayMs * 2^(attempts-1)`, default three
    attempts) held in a `job_retry` side table so the migration stays idempotent,
    and `claimNextJob()` skips a row until its instant passes. When attempts are
    gone the job fails with a readable reason and leaves a `dead_letter` row;
    `replayDeadLetter()` refuses a model principal (`JOBDLQ_FORBIDDEN`) and creates
    a new queued job rather than reviving a terminal one.

- **#201** — **Suggestions are a state machine, and only a human decides.** A model can
    propose and withdraw its own open proposal; accepting or rejecting is
    `HUMAN_REQUIRED` (403) in core, not in the route. Every transition writes one
    audit event carrying the actor's id and kind, edits record a field-level
    `edit_diff` and refuse a no-op, and the store persists each row
    (`suggestions`, a migration appended after the version-history one) so "who accepted this" is answerable from
    `events` alone. Routes: `POST /v1/ideas/:id/suggestions`,
    `POST /v1/suggestions/:id/decide`, `POST /v1/suggestions/:id/edit` (#201).

- **#202** — runtime: a job can now be followed from `queued` to `done` from `events` alone.
    `submitJob` writes `job.queued` in the insert's transaction and `claimNextJob`
    writes `job.started` with the attempt it just incremented. Until now the only
    lifecycle event a reader could see was `job.completed`, so a job that never ran
    was indistinguishable from one that never existed — which is what the end-to-end
    test found first, before it found anything about callbacks.
  - runtime: the documented runtime contract is covered end to end by
    `apps/server/test/local-runtime-e2e.test.ts`. A `node:http` server on port 0 speaks the
    `POST /v1/jobs` dialect, receives the job through `HttpAgentRuntime`, signs the
    callback with the shared secret and lets the job finish through the route. The
    same file asserts that a replayed nonce is refused with the job still completed
    once, and that a runtime answering 500 leaves the job `running` with no
    `job.completed` — retry belongs to the queue (`#197`), not to the callback.

- **#203** — **A parked or killed idea is reachable from every surface.** `POST
    /v1/ideas/:id/park`, `/kill` and `/revive` answer `{id, status}`, refuse a
    model principal with `403 HUMAN_REQUIRED` and an illegal edge with `409
    IDEA_INVALID_TRANSITION`; the idea card shows its status and offers only the
    outcome that is legal from it (`#203`).

- **#204** — The workspace now builds: `pnpm build` runs one `tsc -b` project-reference build
  into `dist/` with `.d.ts` for every package, and each package resolves to
  `./dist/index.js` at runtime, while under the `development` export condition
  (which `tsx` selects) the workspace keeps loading `./src/index.ts`. The canonical schemas are copied next to the
  compiled loader, so a `pnpm pack` tarball imports and runs outside the
  repository, and a multi-stage `Dockerfile` runs the same code as `node` from a
  `node:22-slim` runtime. Two builds of the same tree are byte-identical, and so
  are two packs.

- **#205** — `GET /metrics` serves process-local counters (`http_requests_total`,
    `model_calls_total`, `retrieval_searches_total`) and a millisecond histogram
    for `http_request_duration_ms`, in Prometheus text format, aggregates only.
  - Every request gets a trace id (from `x-request-id` when it is well formed,
    generated otherwise), echoed in the response and written as `trace_id` into
    the `data` of every ledger event the request produces.
  - `LATENT_LOG_LEVEL` (`debug|info|warn|error`, default `info`) is read at
    startup; an unknown value refuses to start. Log fields carrying content or
    credentials are redacted as `[Redacted]`.
  - ADR 0049 records the shape, including why `jobs_total` is not exposed.

- **#215** — gate: fail a review-gate run that posts no check, and report a stale schedule

  `publish_check` now re-reads the head after posting and exits 1 with `no check posted for <sha>` when the check is missing or carries another conclusion, so a dispatch can no longer succeed having done nothing; a skipped dispatch prints the full sha, check id and update time instead of a bare "already success". `review_gate_freshness.py` goes red when the newest successful scheduled run is older than `MAX_AGE_MINUTES` (45 by default).

- **#230** — The release signing-key guard now normalises gpg's `fpr` field with the same
    strip-spaces/upper-case step as `RELEASE_GPG_FINGERPRINT`, so a future gpg that
    emits lower-case or space-grouped hex cannot refuse a correct key with
    `KEY-EXPORT-FINGERPRINT`. `.github/scripts/test_release_key_guard_fixtures.py`
    drives the guard with a stubbed `--with-colons` listing: a zero-`uid` listing is
    refused with `KEY-EXPORT-NO-UID`, a one-`uid` listing is accepted (the boundary
    from the reachable side), and a lower-case space-grouped `fpr` is accepted. No
    refusal code changed. (#230)

- **#278** — ci: `review-gate` now fails closed on a mixed state. A `CHANGES_REQUESTED` review
    by the required reviewer at the head SHA blocks until the newest PASS names that
    review object (`Supersedes: <review-id>`) **and** a human who is not the reviewer
    records `Dismiss: <review-id> at <40-hex sha>` at the same head; a later PASS
    alone no longer retires a block. The summary starts with `mixed state` and names
    the ids still open. Thirteen cases in
    `.github/scripts/test_review_gate_supersede.py`; `docs/review.md` states one rule
    instead of the two that disagreed in `#274`.

- **#351** — ci: add `.github/scripts/branch_protection.py`, which reports the status checks that
    gate `main` by reading **both** sources that can require one — the classic branch
    protection and every active ruleset rule — and comparing their union against
    `ci-ok`/`pr-lint`/`review-gate`/`dependency-review`. A 404 from the classic endpoint is
    reported as `unreadable` (rc 2), never as absent, because GitHub answers 404 both for
    a missing setting and for a token without admin. `--apply` refuses (rc 3) and names the
    sources: changing what may merge is a decision, not a script side effect. No token
    enters CI (`#351`).

- **#360** — server: `GET /v1/ideas/{id}/audit` returns the event log verbatim and the claims
    with a span hash derived at read time (never stored), and the console gains an
    Audit tab over the same read surface, re-read after every console write so a
    decision just recorded appears without a reload; the OpenAPI path, the client
    method and `docs/api.md` follow. (#360)

- **#360** — ci: the required `ci-ok` aggregate is now guarded by a test that fails when its
    body stops invoking `ci_ok.py` or discards its exit status (`|| true`, `;`, a
    trailing `&`, a preceding `set +e`), when `needs` drifts from
    `ci_ok.REQUIRED_JOBS`, or when the job gains `continue-on-error`;
    `codeql-required` gets the same guard.
    A transient checks-API error is retried three times inside the existing
    `max_wait` budget and still fails closed, and the `app.slug` pin is proven by
    test rather than a comment. (#360)

- **#386** — The review gate reads the PASS body, not just its state: a `Diff review:` with
    two distinct `file:line` references, a backticked command after `Ran:`,
    `Addressed:` after a `CHANGES_REQUESTED`, and a `## Split` note past 800 lines.
    `#375` merged without any of them; the gate now says so at the tip.

- **#411** — ### Changed

  - `docs/decisions/README.md` now states that an ADR number is claimed by pushing
    the file, that the pull request which merges first keeps a contested number, and
    the one command that reads the highest number on `main`. A comment cannot
    reserve one (#411).

- **#412** — **Calibration counts observations, and `eval calibration` reuses its store.**
    The `n` field now says what it counts — one observation per
    `(idea, answered variable)`, as ADR 0051 Decision 1 defines it — and the
    command reads the store opened in `main()` instead of opening a second one,
    which was a silent second empty database under `LATENT_DB_PATH=:memory:`.

- **#414** — `latent eval calibration` is advertised where a command is advertised: the
    `latent help` text, the usage every `eval` misuse prints, and the
    `docs/api.md` command list and `--json` table. A new parity test compares the
    flag registry in `apps/cli/src/index.ts` with `HELP` and the docs, so a command
    that ships with a flag key and no help line fails `pnpm check` on the day it
    lands instead of at review.

- **#426** — `docs/api.md` now describes `latent eval calibration` as the top-level
    `{n, excluded_backdated, excluded_unlabelled, brier, bins}` document it prints,
    with no `data:` prefix and no `latent ledger export --json` analogy;
    `excluded_backdated` counts backdated or unreadable timestamps and
    `excluded_unlabelled` counts the adapter drops per first outcome, matching
    `packages/core/src/calibration.ts`, and the markdown heading is `# Calibration`.
    A CLI test now covers `--format md`, including the empty-store
    `No labelled observation` line, and the command-list line is pinned on its own
    so the `--json` table row can no longer stand in for it (#426).

- **#461** — Declare `t3Seats: 1` and `seatLogins: ["HugoXK-bot"]` in `.github/agent/review-policy.json`
    (version 2), with `note` cut to one sentence and a pointer to the ruling. The consumer is the
    team-level merge checker `/home/xuke/work/teams/bin/check-verdict.sh`, which reads this file at
    the pull request's base ref: with no `t3Seats` it applies the PLAYBOOK 11.16 two-seat floor and
    refuses, because the repository names one admitted login. This repository's own `review-gate`
    never read the key — `#460`'s `PASS` at `06:14:16Z` shows that — so what changes is the merge
    decision, not the CI check, and this fragment does not claim otherwise.
  - Record the ruling as `docs/decisions/0070-review-gate-t3-seats.md`: what a seat is, who may
    hold one, who consumes the key, whether one seat is enough permanently, what dropping the
    second reading costs, and whether a change to this policy may clear under this same key.
  - Add `.github/scripts/test_review_policy_seats.py`, red on the previous policy and green now;
    it pins the key, the pointer from `note` to the ruling comment and the ADR, the
    `seatLogins` = `reviewers` invariant, and the sections the ADR must answer.

- **#463** — decisions: ADR `0067` stops contradicting the tree it merged in. Its status is
    `accepted` rather than "proposed (the corpus is not written yet)", the fixtures
    section names the twenty shipped cases instead of calling them blocked, and two
    new sections record why all sixteen ship `license: null` and how the records
    were actually reached — `api.registry.igem.org/v1/parts?name=<slug>`, which the
    draft believed impossible.

- **#469** — `CONTRIBUTING.md` now defines a PASS as an `APPROVED` review whose body names the
    head it read, and says a review's `commit_id` is not evidence of what it covers,
    matching `AGENTS.md` and `docs/review.md` (#469).

- **#473** — store: the five `reconstruction.*` events are now named as evidence and kept by decision, not by omission; `retained_types` means "on neither list".

- **#476** — docs: ADR `0046`'s nineteen citations resolve again. Nine bare filenames
    became repo-relative paths (`verifier.ts:…` → `packages/core/src/verifier.ts:…`),
    three line numbers follow code that moved (`application.ts` 561 → 750,
    `schemas.ts` 66 → 71, `store/index.ts` 1324/1337 → 1916/1929), and
    the prompt citation now names the JSON-encoding that replaced the triple-quote
    interpolation. `check-doc-anchors --file docs/decisions/0046-verifier-ensemble.md`
    reports `19 citations / 18 distinct / 1 file / 0 failed` (#476).

- **#477** — doc-anchors now reads `docs/decisions/0046-verifier-ensemble.md`; the five stale line references in that ADR point at the current code again.

- **#478** — ci: `pr-lint` accepts a `Bundle:` line as a link. A sprint-sized pull request
    that carries up to four cards can name them with `Bundle: #a, #b` instead of a
    `Refs` line; the line must list two to four distinct `#N`, and a malformed one
    is reported with the rule instead of passing as a link. `Bundle:` links and
    closes nothing: the closing keyword stays `Fixes` (#478).

- **#479** — **ci:** the review gate counts a `REQUEST_CHANGES` only when it is a
    `CHANGES_REQUESTED` review. A `Verdict: REQUEST_CHANGES` in a PR issue comment
    or a commit comment is no longer a verdict: it had no review object and no id
    for the `Supersedes:`/`Dismiss:` rule, so it could be retired by a later PASS
    silently or override one without a review. PASS from both comment channels is
    unchanged; the #278 block-retirement cases are untouched (ADR 0090, #479).

- **#480** — **An agent can no longer rewrite a human's open proposal body.** `SuggestionBook.edit()`
    refuses a non-human principal that is not the author with `NOT_PROPOSAL_AUTHOR`, naming
    the caller and the author; the row and the event log are unchanged by the refusal.
    Humans editing agent drafts still succeed (#480).

- **#481** — review-gate: channel 2 now binds to the sha its PASS line names (falling back to a
  prose head reference only for a bare verdict), and head references ignore inline
  code, fences and blockquotes; `approval_sha` reads the verdict line through the
  same prose parser, so a stale or quoted `Verdict: PASS` no longer scores.

- **#499** — `review-gate`: a dismissed review object no longer counts as a PASS while the
    reviews read still answers `APPROVED`, and the dismissal run itself rewrites
    the head's row when the set of scored objects changed (#499).

- **#505** — #505: the T3 failure message says who may not write the approval line

  `pr-lint` refused a T3 without the owner line, and the sentence did not say that the
  line is a human signature -- `.github/scripts/pr_lint.py` only checks its shape. The
  message now names the signer and points at ADR 0070. No rule change: the same bodies
  pass and fail as before.

- **#516** — **ledger:** a claim now has only one path to `verified`: attach a source span and let the verifier judge it. `POST /v1/ideas/{id}/claims/{claimId}/sources` and `latent claim add-source` append the source, promote a supported grade-A/B claim when a snapshot hash binds it, and demote a vetoing span to `contradicted`; `POST .../verify` and `latent claim verify` re-judge the sources already held and demote a `verified` claim that lost its support. Grade-C claims stay unchanged (`C_CANNOT_BE_VERIFIED`), audit payloads carry URL/span/snapshot hashes only, and both routes are gated by the `claims:write` scope; claims are read back inside `GET /v1/ideas/{id}` under `ideas:read` — there is no separate claim-read route and no `claims:read` scope. ADR 0081. (#516)

- **#518** — **config:** `.env.example` no longer documents variables the code ignores. `LATENT_BASE_URL`, `LATENT_BLOB_DIR` (now the read `LATENT_MEDIA_DIR`), `LATENT_CALIBRATOR`, `LATENT_EVOLVER`, `LATENT_RESEARCH_TOOLS`, `LATENT_SEARCH_ENDPOINT`, `LATENT_SEARCH_PROVIDER` and `LATENT_TELEMETRY` are removed; `LATENT_MASTER_KEY` stays but says `reserved` and names #168, and the auth variables the server reads are documented. `apps/server/test/env-contract.test.ts` fails when a documented variable has no reader or a reserved marker outlives its reader. (#518)

- **#528** — docs: nine documents leave the anchor blind spot — `CHANGELOG.md`, `LESSONS.md` and
    ADRs `0026`, `0030`, `0035`, `0045`, `0051`, `0054` and `0070` are now checked by
    `scripts/doc-anchors.json`; the historical re-measurements in them lose their
    `:line` instead of gaining a needle that exists only today, and the live citations
    point at the ranges and symbols that hold them at this head.

- **#539** — server: refuse to generate the auth token outside the repository root

  `resolveAuthFromEnv` now takes an explicit `root` and, in the generated-token branch only, refuses with `AUTH_TOKEN_FILE_OUTSIDE_ROOT` before it creates any directory or file, so a `cwd` that the operator did not choose can no longer become a credential file. The refusal sits behind the "no token yet" read: a token that already exists at the default path, and a configured `LATENT_AUTH_TOKEN_FILE` outside the root, are still read, so an existing deployment keeps starting.

  Refs #539, ADR 0086.

- **#552** — `pr-lint` now reads the comment an `- Owner approval:` line names and fails when that
    comment does not name the head sha, so a T3 signature no longer survives a new commit (#552).

- **#560** — **ci:** `pr-lint` refuses an owner approval comment whose `updated_at` is
    later than its `created_at`. The approval line names a comment id, and the
    comment's body is mutable: without the check, an owner could approve one head,
    the branch could move, and an edit to the same comment would bind the approval
    to the new head retroactively. An unedited comment that names the head still
    passes; a whitespace-only edit is still an edit and no body comparison is
    made (ADR 0088, #560).

- **#584** — Two decision numbers were each carried by two decisions on `main` since
    2026-12-07: `0061` named both the suggestion state machine and owner scoping,
    and `0062` named both the review-gate body sha and envelope encryption. The
    later file in each pair is renumbered — `0061-store-owner-scoping.md` becomes
    `0092-store-owner-scoping.md` and `0062-store-encryption-at-rest.md` becomes
    `0093-store-encryption-at-rest.md` — and every citation that meant the later
    file now names the new number (#584). "See ADR 0061" / "ADR 0062" again have
    exactly one referent each.

- **#607** — The review gate no longer treats "the newest `review-gate` run already carries
    this conclusion" as proof that it published the gate. It re-reads all same-name
    runs and the run's check suite, and exits red with the head, run id and suite
    conclusion when a newer run exists, the run sits in a cancelled or timed-out
    suite, or the suite cannot be read. A healthy readback still exits 0 and writes
    nothing, so a dispatch loop does not repaint the same head (#607).

- **#608** — **cli:** `latent taste show|clear|enable|disable` exposes the opt-in taste
    model: fixed-order weights and a sample count, a clear that returns the exact
    cold-start bytes, a stored disable marker, and `LATENT_TASTE=off` as the same
    switch without a write. A disabled model writes no `taste.learned` row, and
    the application gains the opt-in decision hook the CLI wires. An unknown
    subcommand is `TASTE_UNKNOWN_SIGNAL`, exit 1 (#200, #608).

- **#629** — Document that the auth root guard also gates the default-path read when generation is enabled, so ADR 0100 and its comment match the code.

- **#636** — `docs/review.md` now says what a red `ci-ok` from queue starvation means: a leg
    with an empty `runner_name` and a tens-of-minutes `created_at`→`completed_at`
    gap was queued and cancelled, not run and failed (`started_at` proves nothing —
    GitHub writes it for a queued job; the shape is `#610` at `1b89be60`). Two rules
    follow: at most one manual `gh run rerun --failed` per head, and a cancelled leg
    may simply belong to a run that a newer one superseded — `.github/workflows/ci.yml`
    cancels within a branch, `.github/workflows/pr-lint.yml` within a PR, so the
    sha-scoped `?head_sha=` check covers both (#636).

- **#642** — The doc-anchor manifest now lists every `docs/**/*.md` page: a page that is not registered fails the check by name (`E-UNREGISTERED`), a registration with no page behind it fails as `E-STALE`, and the 101-entry waiver array is gone. The nine pages it had been hiding are registered and their citations repaired — `docs/decisions/0083-server-exposure.md` plus eight more pages with stale ranges or paths (`docs/code-standards.md` and the decision records `0032`, `0034`, `0043`, `0048`, `0052`, `0074`, `0101`) (`#642`).

- **#645** — The security model and ADR 0086 now cite `installAuth` at `auth.ts` line 316, and the startup refusal at `resolveAuthFromEnv` / `auth.ts` lines 123-131 called at `index.ts` line 2564, instead of pointing at a route-table row and a guard that only consume those symbols (`#645`).

- **#651** — pr_lint now refuses a declared risk tier that the touched paths outrank: a body that says T0 while touching `apps/server/src/auth.ts` fails with the path named. The table only raises a tier and never lowers one, so the T2/T3 requirement rows keep reading a single value (ADR 0105).

- **#667** — The `#632` base-sha resolve step is now pinned to fail closed **by shape**:
    a new head-only module rejects any `resolved="${resolved:-…}"` default or
    `|| main` fallback and requires the documented `tried:` line followed by
    `exit 1`. The message prefix shared with the dispatch-input branch no longer
    lets line 200 of `.github/workflows/ci.yml` satisfy the assertion, so a silent
    `|| main` can no longer stay green (#667). The assertions live in
    `.github/scripts/test_ci_gate_tests_base_shape.py` because `test-integrity.sh`
    forbids editing a base gate test and `gate-tests.sh` runs a head-only test file
    precisely because it is absent at base.

- **#671** — Decide the env-contract test's source-file filter on the repository-relative path, so a checkout under a directory named `test` no longer drops every source file and reports every documented variable as unread (`#671`).

### Fixed

- **#170** — `POST /v1/fragments` and `POST /v1/ideas` answer `400
    INVALID_IDEMPOTENCY_KEY` when a request carries more than one
    `Idempotency-Key` header. Node joins duplicate header lines with `", "`, so the
    old code stored a key that matched neither value, and a retry that sent the
    header once was a different key that wrote a second resource.

- **#388** — build: `apps/cli/tsconfig.build.json` now declares the `packages/novelty` project
    reference it was missing, so a clean `pnpm build` succeeds on the first run
    instead of failing with `TS2307: Cannot find module '@latent/novelty'` and
    passing only on the second. The sweep over all nine `tsconfig.build.json`
    files finds no other gap.
  - ci: the `node` job wipes `apps/*/dist packages/*/dist`, builds from a clean
    tree, and runs `scripts/check-pack.mjs`, so the artefact path ADR 0048
    describes is exercised on every pull request instead of never.

- **#389** — cli: `latent interview --json` reports `remaining` as the number of questions a
    person can still be asked — askable and unanswered — so a finished interview is
    `0` with `complete: true` instead of `1`; stdin reaching EOF now pauses the
    interview with a message and an envelope instead of exiting silently; and the
    server's question box is rendered by the shared renderer, so its controls answer
    the question they belong to.

- **#390** — core: a `number` constraint answer is a decimal literal and nothing else. `0x100`,
    `0b111110100`, `0o1000` and `1e3` are refused with `INVALID_CONSTRAINT_ANSWER`
    instead of being read as 256, 500, 512 and 1000 and written to the constraint
    state as a confident decimal, both in `answerConstraint` and in the CLI
    interview parser. Padded and signed decimals (`" 2500 "`, `"+2500"`, `"2500.5"`)
    still answer.

- **#391** — release: the fold refuses a changelog fragment whose bullet is already in
    `CHANGELOG.md`, naming the fragment and the line it collides with. `#331`'s
    fragment repeated the released `#186` bullet byte for byte and every guard
    stayed green, because `prepare()` folded top-level fragments without ever
    reading what the changelog already carried.

- **#395** — ci: name the two `node` legs so the trusted publisher can find them

  The `node` job's matrix legs now set their own names (`node`, `node-macos`)
  instead of inheriting `node (os, version)`, which `ci_ok_publish.py` cannot
  match; the `node` job id, `needs: node` and `ci_ok.py`'s required list are
  unchanged.

- **#401** — ci: refuse two changelog fragments that repeat one bullet in a fold (#401)

- **#429** — The review gate now reads the sha an `APPROVED` review's body names instead of
    the review object's `commit_id`, which GitHub moves to the new head; an
    approval that names a stale sha, or names none, no longer passes (#429).

- **#435** — release: `sbom.py`'s `purl()` and its `PURL` check now share one character set, so a
    component whose version carries build metadata (`1.0.0+build.1` → `%2B`) or
    whose name contains `~` is no longer emitted by the builder and then refused by
    `--verify`. Before, a release could not be completed for such a package: the gate
    ran on a document the same script had just written, and there was no
    operator-side fix. The verifier now admits a percent-encoded octet in the name
    and the version (the form `quote(..., safe="")` produces) and keeps `~` raw,
    which RFC 3986 leaves unreserved; decoding the reference returns the inputs.

- **#467** — `reconstructionMetrics` now refuses a `ReconstructionWindow` it cannot read
    truthfully instead of widening it to all of history: a `windowDays` that is not
    a positive integer, a product that overflows (`1e308`), and a present-but-invalid
    `now` throw `ReconstructionWindowError` from `packages/core/src/index.ts`, naming
    the value it got. The inclusive lower edge and the counting math are unchanged.
    (#467)

- **#496** — eval: measure the diversity gate's structural term over the fields both sides
    carry, not over all three the schema defines. A pair carrying one shared field
    that agrees — an identical statement with an identical mechanism — now scores
    distance `0` (`DUPLICATE_VARIANTS`) instead of `0.2667`, which cleared the
    `0.25` floor and let the gate refuse nothing on that shape. The weights, the
    floor, the duplicate threshold and the text term are unchanged; ADR 0060 states
    the basis. (#496)
  - cli/server: answer a diversity refusal with the gate's own code on both
    brief-compile paths. An idea whose variants collapse, written before the gate
    existed, now gets `422` with the gate's code, score and floor from
    `POST /v1/ideas/{id}/brief`, and `latent brief` exits `3` with
    `DIVERSITY_BLOCKED` plus `details.diversity_code`, instead of an internal
    error; the row is not rewritten and stays readable and `viable`. `docs/api.md`
    documents both refusals. (#496)

- **#546** — fix(core): a claim-source attach no longer overwrites, guesses or misstates its record (#546)

  Three follow-ups from `#517`, which passed review with them named as non-blocking.

  **Concurrent attach (T2).** `attachClaimSource` read the claim, awaited the
  verifier, then wrote the claim back read-modify-write. Two attaches overlapping in
  that window both judged the same snapshot and the second dropped the first source —
  including a veto, which left the claim `verified` with the dropped source's
  `claim.source_added` event naming a row that no longer held it. The attach now
  re-reads inside the transaction and re-judges when the row moved, bounded at three
  retries (`CLAIM_BUSY`).

  **Guessed veto attribution (T2).** `vetoingSource(...) ?? source` fell back to the
  source just attached when the verifier returned a veto with `span_hash: null`. Over
  two or more spanned sources that wrote the wrong row into `claim.contradictions`,
  possibly the supporting one. Such a veto is now refused with `VETO_SOURCE_UNKNOWN`
  before any store write, and the `ClaimVerifier` port says a veto must name its span
  when the claim holds more than one.

  **Re-judge race (T2).** `rejudgeClaim` had the same read-await-write window and
  would write a claim computed from a snapshot a concurrent attach had already
  moved, dropping the attached source. It takes the same compare-and-retry loop and
  is covered by `packages/core/test/claim-source-concurrency.test.ts`.

  **Refusal too wide (T2).** The new `VETO_SOURCE_UNKNOWN` guard refused every veto
  the verifier did not attribute, including a claim whose sources carry no span at
  all — those have nothing to disambiguate, and refusing made such a claim
  impossible to contradict (`docs/decisions/0036-contradicted-claim-blocks-brief.md`).
  The guard now keeps the pre-#546 fallback for zero spanned sources and refuses
  only `spanned > 1`; the message says which case it is.

  Both shapes above were chosen over a per-claim in-process queue: the store is
  `node:sqlite` and the CLI and the server are separate processes over one file, so
  a mutex orders callers in one process only; the conflict check inside the write
  transaction spans both.

  **False record (T0).** `changelog.d/516.changed.md` claimed a `claims:read` scope
  that does not exist; claims come back inside `GET /v1/ideas/{id}` under
  `ideas:read`, and both source routes are gated by `claims:write`.

- **#551** — A gate decision whose `reason` is not a string answers `400 INVALID_REASON`
    instead of `500 INTERNAL`. The waiver branch called `reason.trim()`, so a
    number, boolean, array or object raised a `TypeError` that read as a server
    fault; the route now refuses it before the gate is touched, and an empty reason
    on a waiver stays `400 APPROVAL_REQUIRED` (#551).

- **#581** — security: suggestion `propose`, `decide` and `edit` now take their identity from
    the bearer token resolved by `installAuth`, not from `body.principal`. A token
    that names an `agent` or `service` principal can no longer send
    `{"principal":{"kind":"human"}}` to accept its own proposal, and a well-formed
    body principal that disagrees with the token is a `403 PRINCIPAL_MISMATCH`
    instead of a silent override. A malformed body principal stays a
    `400 INVALID_PRINCIPAL`, so the two refusals remain distinct. `park`, `kill`
    and `revive` use the same rule; `auth: "off"` keeps the body as the only
    source, so the local opt-out is unchanged. `POST /v1/ideas/:id/gates/:gateId/decide`
    and the claim routes still use the deployment principal and are named as
    tenancy follow-up (#580), not silently changed here. (#581)

- **#624** — Support a claim made only of short tokens in `source fetch`: fall back to a verbatim whole-word sentence match, and report `SOURCE_SPAN_UNSUPPORTED` instead of the generic `no source span` when no sentence carries it.

- **#630** — The gate decision, claim source attach and claim re-judge routes now bind their
  write principal to the bearer token: a body `principal` that disagrees is `403
  PRINCIPAL_MISMATCH` and a malformed one is `400 INVALID_PRINCIPAL`, instead of
  being silently ignored and written as the deployment principal. A token caller
  that omits the body principal is unchanged; so is `auth: "off"`, where the
  deployment principal remains the fallback. The two claim routes record no actor,
  so their change is the request-level check alone. Docs: `docs/api.md`; ADR 0076
  (`docs/decisions/0076-local-api-principal.md`). Refs #630.

- **#631** — `review-gate`: `verify_posted()` re-reads the head for up to 30s after a write
    instead of reading it once. `#616` posted its check and was red 0s later because
    `filter=latest` still returned the previous run; the gate now waits for the row
    it wrote (by id) before calling the write lost.

- **#632** — `ci`: the `gate-tests` job resolves its base sha from `pull_request.base.sha`,
    `event.before`, a new optional `base` dispatch input, or `merge-base
    origin/main HEAD` — and fails closed with `::error title=ci::` when none
    resolves. A `workflow_dispatch` used to pass an empty `BASE_SHA` and die at
    `gate-tests.sh:10`, turning the whole `ci` run red for its trigger.

- **#640** — Lock the bearer-principal binding of `park`, `kill` and `revive` so a token that names an agent cannot write as a human.

- **#646** — A retain without a data key no longer replaces an existing sealed blob of the same content with a plaintext copy (`#646`).

- **#648** — A pre-placed default-path auth token is now recorded as `source: "default-file"` instead of `"generated"`; `"generated"` still means this process created the file (`#648`).

- **#658** — A `publishedOnOrBefore` cutoff that names a day the month does not have is refused instead of being rolled forward to the next month (`2019-04-31` became May 1, `2019-04-31T00:00:00Z` became May 1 as well through `Date.parse`). The calendar check runs on the leading date before the value is parsed, so it no longer depends on which syntax the cutoff uses, and an absent cutoff still passes everything.

- **#678** — A date-only cutoff whose year is below 100 no longer widens to `19xx`: `0050-06-30`, `0050-06` and `0050` now bound at the end of that day, month and year instead of 1950.

- **#681** — A short-token claim no longer matches inside a negative number or a non-ASCII range: `5 °C` is not found in `-5 °C` or `−5 °C`, and `5` is not found in `n = 3−5`. Both boundaries of the verbatim match now share the joiner set, including the minus sign and the non-breaking hyphen.

- **#684** — A cutoff whose leading date names a day its month does not have is refused even when the timestamp uses a lower-case `t` or a tab as the separator. `2019-02-29t12:00:00Z` was read as March 1 and widened the publication bound; it now returns the same refusal as `2019-02-29T12:00:00Z`, while a real leap day in the lower-case form still works.

- **#686** — cli/store: `latent ops media-check` and `latent ops encrypt-media` decide
    "sealed" by the envelope's full shape (the `v1:` prefix, strict base64, and at
    least the 28-byte nonce and tag), not by the prefix alone. A legacy plaintext
    blob whose bytes start with `v1:` is reported plaintext and migrated; a
    shape-valid blob that is wrongly keyed, missing a key or corrupt is reported
    `unreadable`, left byte-for-byte unchanged by `encrypt-media`, and exits `1`.

- **#687** — `source fetch --cutoff` now refuses a non-ISO date with a usage error instead of passing it to `Date.parse`. A date such as `2020/02/30` was silently rolled forward to March 1 and could attach a source; the command's ISO contract is now enforced for the date part.

- **#689** — `Store` now sets its 5 s busy timeout before the first statement on the database handle. Opening a store while another connection held a lock could fail at once with `database is locked`, which made the concurrent-append test intermittently redden the gate.

- **#692** — A short-token claim no longer matches inside a multiplicative expression: `5` is not found in `5×10^3` or `5·10^3`, and `10` is not found in `5×10^3`. The shared numeric joiner set now includes the multiplication signs.

- **#694** — A cutoff year below 100 no longer widens to `19xx` when the date and time are separated by a space or tab: `0050-06-30 12:00:00Z` bounded at 1950 and let a 1950 source through. The `T` form and the date-only forms already kept the year.

- **#696** — A short-token claim no longer matches inside a numeric expression when it is next to an exponent or an ASCII arithmetic operator: `3` is not found in `5×10^3`, and `5` is not found in `5*10^3`, `5^3`, `5/10`, `5÷10` or `5+10`. The shared numeric joiner set now includes the caret and the ASCII operators.

- **#698** — A cutoff year below 100 no longer widens to 19xx/20xx when the date uses a one-digit month or day, or when a year-month value carries a space- or tab-separated time. These non-ISO shapes are now refused, while canonical date-only and date-with-day time values keep bounding at the year they name.

- **#700** — A signed cutoff year below 100 no longer widens to 19xx. A leading `+` or `-` hid the year from the lower-century guard; the signed non-ISO form is now refused, while canonical lower-century date-only and date-with-day time values keep bounding at the year they name.

- **#702** — A cutoff year below 100 with one to three leading digits no longer widens to 19xx or 20xx. `050-06-30` and `050` had been read as 1950, `99` as 1999 and `005-06-30` as 2030; these short non-ISO forms, including short years followed by a whitespace-separated time or `/`/`.` separators and signed short forms, are now refused, while canonical four-digit lower-century date-only and date-with-day time values keep bounding at the year they name.

- **#704** — A short-token claim next to a plus-minus sign or a colon no longer matches inside the wider numeric expression. `5` is no longer accepted from `5±0.2` or `5:10`; the whole expressions still match, and standalone values and units are unchanged.

- **#706** — A short-token claim next to a fullwidth or typographic numeric joiner (ratio colon, fullwidth plus/asterisk/solidus/caret, division or fraction slash, dot/asterisk operators, minus-or-plus, and the range tildes) no longer matches inside the wider expression. The whole expressions still match, and standalone values and units are unchanged.
  A colon is a numeric joiner only when it follows a numeric expression, so punctuation colons before a value (`温度：5°C`, `Note:5`) still match while ratios (`5：10`, `5:10`) remain refused.

- **#708** — A short-token claim that begins with a non-numeric word is supported after a numbered-label colon again (`Sample 5：pH 7`, `n = 3`). Numeric pairs, including signed and decimal forms (`5：10`, `5:10`, `5：-5`, `5：.5`), and label colons before values (`温度：5°C`, `Note:5`) are unchanged.

- **#726** — release: `fold()` strips a leading list marker from a fragment's first line, so a
  marker-led fragment no longer emits a second dash after the `- **#N** —` prefix.
  `bullet_of()` and `published_bullets()` normalise through the same helper, so
  both duplicate guards compare the sentence the fold actually emits — including
  against the three historical doubled-dash entries already in `CHANGELOG.md`.

### Security

- **#567** — security: `resolveAuthFromEnv` no longer falls back to `cwd` when `root` is
    omitted. The `#539` containment guard compared the generated token's path
    against `root`, but `root ?? cwd` made the comparison vacuous for any caller
    that did not pass `root`, so an embedder held a boundary that could never fire.
    A generation-enabled call without a non-empty `root` is now refused with the typed
    `AUTH_ROOT_REQUIRED` before the default path is read or any directory is
    created. The server already passes `REPO_ROOT` and is unaffected; an explicit
    `LATENT_AUTH_TOKEN`, a `LATENT_AUTH_TOKEN_FILE` (including `/run/secrets/...`),
    `LATENT_AUTH=off`, `generate: false`, and an existing token read with a root
    keep their behaviour. ADR `0100`;
    `apps/server/test/auth-root-default.test.ts` pins the refusal, the
    outside-root refusal and the existing-token read. (#567)

- **#582** — security: a retained media blob is now sealed under the store envelope when
    `LATENT_STORE_KEK` is set, so a captured voice note or image is not a plaintext
    file under `data/runtime/media` even though the database row already was.
    `Store.sealBlob`/`openBlob` reuse the same DEK and the same `v1:` format as the
    rows; the content-addressed name stays the plaintext sha256, so dedupe and the
    fragment's `media` field are unchanged. `latent ops media-check [--json]`
    reports each blob as `sealed`, `plaintext` or unreadable and exits `1` until the
    directory is clean; `latent ops encrypt-media [--dry-run] [--json]` migrates
    legacy plaintext blobs atomically and refuses with `ENC_KEY_MISSING` before
    writing when no key is open. A sealed blob read without the key is
    `ENC_KEY_MISSING`, and one sealed under another key is `DECRYPT_FAILED`; neither
    returns ciphertext. Without a key the deployment stays plaintext end to end,
    matching the database, and the READMEs now say that instead of claiming media
    is unencrypted. ADR `0099`; `apps/cli/test/media-encryption.test.ts` pins the
    sealed-on-disk, wrong-key, migration and delete paths. (#582)

- **#713** — security: add the ScienceDiscovery research-tool adapter trust-boundary threat
    model, including offline-by-default retrieval, explicit live opt-in,
    fail-closed errors, provenance preservation, credential redaction, and the
    exclusion of code execution and sandboxing from Latent scope. (#713)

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
