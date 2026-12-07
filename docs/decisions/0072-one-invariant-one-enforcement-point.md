# 0072 — One invariant, one enforcement point

- Status: accepted
- Date: 2026-12-06
- Decision owner: Latent Product (owner ruling of 2026-12-04T11:16Z on #157),
  implemented by Latent Dev 1
- Context issue: #157
- Frozen path: none — this record changes no runtime rule; it names the existing
  ones and adds a lint rule about pull request bodies.

## Owner approval

Owner instruction recorded on #157: comment 7409907673 at 2026-12-04T11:18:10Z,
"write the ADR as proposed — one invariant, one enforcement point". This ADR is
that record; the issue carries the same comment id.

## Context

Risk tiers, frozen paths and owner approval are prose. A tier that no check can
recompute is a wish, and a rule enforced by "remember to call it" is only as
strong as the entry point someone remembered. Invariants currently live in
`packages/core/src/ledger.ts`, `packages/core/src/gates.ts`,
`packages/core/src/verifier.ts`, `packages/core/src/contradiction.ts` and
`packages/store/src/index.ts`, and new entry points can bypass any rule that is
not named as *the* place it is enforced.

## Decision

Every invariant has exactly one enforcement point, and a short list of entry
points allowed to call it. A second implementation of the same rule is the defect.

| Invariant | Enforcement point | Entry points allowed to call it |
|---|---|---|
| A hard gate is decided by a human | `packages/core/src/gates.ts` | `packages/core/src/application.ts`, `apps/cli/src/index.ts` |
| A verified claim has a supporting span | `packages/core/src/verifier.ts` | there is no separate verify module; callers reach it through `packages/core/src/application.ts` and `packages/core/src/compiler.ts` |
| Promotion is a single gate | not yet implemented; the enforcement point arrives with #158 | none until #158 lands |
| A contradiction blocks the brief | `packages/core/src/contradiction.ts` | `packages/core/src/compiler.ts`, `packages/core/src/application.ts` |
| Owner scope is applied by the store | `packages/store/src/index.ts` | `packages/core/src/application.ts`, `apps/cli/src/index.ts`, `apps/server/src/index.ts` |

The multi-entry test that proves it — every allowed entry point, plus a negative
control that calls a disallowed one — arrives with #154. Until then this table is
the rule and the paths are checked for existence by A5 of #157.

Two boundaries: #137 regenerated schema types and is delivered, so this record
does not regenerate them; #148 added the frozen-path sentence to an ADR and is
delivered, so this record extends that rule to per-invariant enforcement points
rather than restating it.

### The lint copy

The rule is machine-checkable where it is cheapest: the pull request body. The
merge gate reads the body, not the diff, so `pr_lint.py` now requires

- `- ADR: docs/decisions/NNNN-<slug>.md` when the checked tier is T2 or T3;
- that the named file exists on the base branch or in the pull request;
- `- Owner approval: <comment id> at <ISO timestamp>` when the checked tier is T3.

`TIER_RE` remains the source of the tier. The script never computes a tier from a
diff: that would be a second enforcement point for the same invariant. The
`Owner approval:` line is the machine-checkable copy of the evidence form in
`docs/code-standards.md`.

## Consequences

- A T2/T3 pull request whose body names no ADR, or names one that exists nowhere,
  fails `pr-lint` before review.
- A T3 pull request without a recorded owner approval fails the same way; a
  sentence claiming concurrence does not satisfy it.
- The rule cannot check the diff. T2/T3 correctness still rests on the reviewer,
  and this record does not claim the lint computes a tier.
- The PR that adds this rule is linted by the base copy of the script, which is
  why A1's unit tests, not this pull request's own body, are the evidence.
