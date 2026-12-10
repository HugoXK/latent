# 0032 — One application service under the CLI and the API

- Status: accepted — **T3 by ruling**; owner approval is required and is
  recorded as a delegated line bound to the merge head (see Consequences)
- Date: 2026-12-01
- Owner: HugoXK
- Issue: #185

## Context

`apps/cli/src/index.ts` and `apps/server/src/index.ts` each implemented the same
use cases against the store: capture a fragment, develop an idea, answer a
constraint question, decide an assumption, decide a gate, compile a brief. The
two copies already disagreed in small ways — the CLI normalised a gate status
through its own `parseGateStatus`, the server had its own four-value list; the
CLI printed `message` on a CLI error, the server mapped the same failure to a
different body — and every new surface (`#188` is a UI over the same routes) had
to re-derive the ordering rules: a blocking question before a brief, a gate
decision stamped `decided_by: "human"`, an event appended for each mutation.

The frozen pieces were never duplicated: the ledger, the verifiers, the gate
engine and the promotion rule live in `packages/core` and stay there. What was
duplicated was the *orchestration* of those pieces.

## Decision

1. `packages/core/src/application.ts` exports `createApplication({ store,
   reconstructor, vertical, clock? })` and the `Application` port. It is the only
   place that sequences a use case: it reads through a structural
   `ApplicationStore` port, calls the existing pure functions (`develop`,
   `answerConstraint`, `applyGateDecision`, `compileBrief`, `verifyEvidence`),
   writes the result back, and appends the event. No rule moves out of
   `packages/core`; no rule is re-implemented in `apps/`.
2. The service boundary owns two error kinds. `ApplicationNotFoundError(kind, id)`
   is a lookup miss and becomes exit 2 / `404 NOT_FOUND`;
   `ApplicationValidationError(code, message)` is a bad argument and becomes
   exit 1 / `400` with the same `code` on both surfaces. `code` is the stable
   string the API already published (`INVALID_FRAGMENT`, `INVALID_GATE_STATUS`,
   `INVALID_CONFIDENCE`), so the wire contract does not move.
3. `clock` is injectable; every timestamp a use case writes — fragment, idea
   version, gate decision, brief — comes from it. A test pins one timestamp for a
   whole chain.
4. The CLI and the server are shells: argument parsing and output formatting on
   one side, HTTP parsing and status codes on the other. Both keep their existing
   shapes — the CLI's `--json` envelopes and the API's bodies are unchanged.
5. Reads go through the same port. `listFragments(limit)` and `listIdeas({ status,
   limit })` exist so the UI's two list endpoints (`#289`) do not reach past the
   service into the store; the ordering the route used to apply inline (most
   recently updated first) now lives here, with a test.
6. `compileBrief` verifies the evidence itself, unconditionally, before it
   compiles: the deterministic verifier is offline and costs milliseconds, and a
   brief that skips it would let the caller decide whether a claim is `verified`.
   `AGENTS.md` rule 2 makes that a property of the evidence, not of a flag. The
   CLI keeps accepting `--verify` so existing invocations do not break, and it no
   longer changes what happens; the API gained no `verify_evidence` field, so the
   wire contract matches the one `main` already published.
7. `decideGates(ideaId, status, { reason })` forwards the reason to each gate, so
   `latent decide <id> --all waive --reason ...` keeps working; without a reason
   the gate engine still refuses a waiver.

## Alternatives

- **Leave the duplication and document it.** Rejected: two surfaces already
  disagreed on a status vocabulary, and `#188` would be the third copy.
- **Put the service in `apps/server` and have the CLI import it.** Rejected: the
  CLI would depend on Fastify, and the frozen core would gain a shell dependency.
- **A generated SDK over the HTTP API for the CLI.** Rejected for now: it would
  make the CLI require a running server, which the local-first contract forbids.

## Consequences

- A new surface calls `createApplication`; it does not touch the store, for a
  mutation or for a list read. A route that reaches past the service is a review
  finding.
- Behaviour is intended to be unchanged, so the tests are of two kinds: 18 service
  tests that fail on the base tip because the module does not exist yet, and 6
  route tests that pin the shared vocabulary (four gate statuses, `NOT_FOUND`,
  `INVALID_GATE_STATUS`, `REASON_REQUIRED`, counts equal to `store.counts()`).
- The service is not a domain boundary: it may not interpret a gate, verify a
  claim or promote an idea itself. Those stay in the frozen modules.
- `docs/architecture.md` gains a "Application service" subsection; both READMEs
  name it under `packages/core/`.
- No migration note: no schema, migration or fixture changes.
- **Risk tier.** The diff computes **T2** (`docs/code-standards.md:67`, `gate engine`): this ADR
  adds `packages/core/src/application.ts` and rewires `apps/cli/src/index.ts` and
  `apps/server/src/index.ts`; no ledger, verifier, gate-engine, promotion-rule or
  frozen-path file is touched, and there is no schema or migration. The operative
  tier is **T3 by ruling** (Chief, comment `7301293898`): the field this PR
  removes decided whether the deterministic verifier ran before a brief compiled,
  which is an input to the promotion rule. The disagreement is recorded here
  rather than settled by a label.
- **Owner approval is required at T3 and is recorded.** The delegated owner line
  is bound to the merge head and lives in the pull-request thread; the earlier
  lines (`7301316647` at `36e54217…`, `7301489770` at `7bd4c76f…`) are void with
  the heads they name. Only a squash merge at the head named in the operative
  line is permitted.')
