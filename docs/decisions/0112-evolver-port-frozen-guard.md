# 0112 — Evolver port, frozen-path guard and offline no-op adapter

- **Status:** accepted (T2; a PASS at the tip is the gate)
- **Date:** 2026-12-29
- **Owner:** HugoXK
- **Context issue:** #783
- **Decision owner:** Latent Lead for #783

## Context

`docs/decisions/0005-ecosystem.md:32` (`Evolver`) and
`docs/architecture.md:427-432` (`Evolver`) name the evolution port behind a
held-out gate and a frozen-path guard, but `packages/core/src/ports.ts` has no
`Evolver` type and no adapter exists. #56 stays blocked with acceptance criteria
only. The ledger, verifiers, gate engine, state machine and claim-source verifier
are frozen; the architecture requires a candidate touching them to be rejected
before evaluation.

## Decision

Add `Evolver`, `Artifact`, `Dataset`, `Candidate` and `Evaluation` to
`packages/core/src/ports.ts` and export them from `@latent/core`. The signatures
match `docs/architecture.md:427-432` (`Evolver`). `Candidate.files` is the whole
proposed file set, not a patch, because `evaluate` receives only the candidate
and the held-out dataset. `Evaluation.passed` is true only after positive
held-out evidence, and `score` is null when none was produced.

Add the pure `frozenPathViolations(paths)` guard in
`packages/core/src/evolver.ts`. It rejects absolute or root-escaping paths and
normalizes separators, `.` and `..`, refusing frozen files and paths below them:

- `packages/core/src/ledger.ts`
- `packages/core/src/verifier.ts`
- `packages/core/src/verifier-quantities.ts`
- `packages/core/src/existence.ts`
- `packages/core/src/gates.ts`
- `packages/core/src/state.ts`
- `packages/core/src/claim-sources.ts`

Add `FrozenPathError` (code `FROZEN_PATH`) and `evaluateWithFrozenGuard`, which
throws before invoking the evaluator.

Add `NoopEvolver` in `packages/adapters/src/noop-evolver.ts` as the deterministic
offline fixture: `propose` returns `[]`; `evaluate` uses the guard and returns a
typed `Evaluation` with `passed: false`, `score: null` and the fixed reason
`NoopEvolver does not evaluate candidates.` It uses no model or network and is
not re-exported from `packages/adapters/src/index.ts`, so server and CLI startup
do not load it. It is not wired into a request path.

Update `docs/architecture.md:448` (`NoopEvolver`) to name the no-op as the default
`Evolver`, and add `changelog.d/783.added.md`. No schema, ledger or other frozen
file is edited.

It is not a frozen path (ledger, verifier, gate engine, promotion rule), so owner
approval beyond the ADR review is not required.

## Alternatives

- A patch-shaped candidate would make `evaluate` depend on the base artifact,
  which the port does not pass. Rejected.
- A no-op that returned `passed: true` would fabricate evidence; it must fail
  closed. Rejected.
- Exporting `NoopEvolver` from the adapters barrel would load an evolver on the
  server/CLI request path. Rejected.
- AgentDescent or a live model is a later adapter slice and needs model/network
  scope. Not in this PR.

## Consequences

- The port and guard are executable offline; behavior on the request path is
  unchanged.
- The guard is a path policy only. It does not inspect content, symlinks or case;
  expanding the frozen set is a policy change, not an adapter detail.
- Rollback: remove the new port types and files, the core export, the architecture
  sentence and the changelog fragment.

## Risk and rollback

T2: the change adds gate coverage with no runtime behavior. Rollback is the file
removal above; no schema or data migration is involved.

## Reconsider when

The first live or model-backed `Evolver` is wired, or the frozen surface grows.
Both require routing through `evaluateWithFrozenGuard` and updating this record.
