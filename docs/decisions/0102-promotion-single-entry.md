# 0102 — one writer for `viable`: the promotion rule in core

- Status: accepted
- Date: 2026-12-09
- Amended: 2026-12-11 — the root schema conditional, the invariant pin and the
  legacy-row repair ship in the same diff; "What this tip claims" below describes
  what actually lands, not slice A's earlier tip.
- Decision owner: Latent Dev, on the Owner ruling recorded in #158
- Context issues: #158, #597
- Supersedes part of: #545
- Risk tier: **T3**. The promotion rule is a frozen path (AGENTS.md §5); the
  approval at the pull request tip and the owner approval on the parent issue are
  the conditions for merging it.

## Context

`#158` found that `viable` was reachable from two directions with no evidence
check. `gatesPromote` in `packages/core/src/gates.ts` and the
`verifying → viable` edge in `packages/core/src/state.ts` were pure predicates
with no production caller, so nothing in the application layer enforced them.
Any embedder holding a `Store` could write a `viable` row directly, and the
schema accepted it because `status` was a bare enum. The actor that made an idea
viable was never recorded, so a `viable` row could not answer who promoted it or
on which gates.

`#545` proposed the whole rule in one 42-file diff. The chief ruled that diff
splits into three independently revertible slices, and AGENTS rule 6 makes the
slices three issues:

- `#597` (this ADR) — the rule itself: `promote()` is the only writer of
  `viable`, and `transition()` refuses a bare move.
- `#598` — the HTTP and CLI surfaces.
- `#599` — the schema conditional that requires the record exactly while
  `viable`/`briefed` and forbids it elsewhere.

## Decision

**`promote()` is the only function that creates a promotion record from gates,
and `transition()` refuses a move to `viable` unless the caller restores a
coherent record from history.** The split is deliberate: this slice changes the
runtime rule, while the schema conditional that would make a bare `putIdea`
invalid ships as `#599`.

1. `packages/core/src/state.ts` gains `promote(idea, gates, actor, options)`.
   It refuses:
   - a blocking gate that is `fail` or `unknown`, with `NOT_PROMOTABLE` naming
     the gate ids;
   - an empty gate set, with `NOT_PROMOTABLE` — no evidence is not evidence;
   - a waiver actor that is not human, with `HUMAN_REQUIRED`;
   - a blank or non-string waiver reason, with `REASON_REQUIRED` (checked
     because JSON and argv are untyped; a `TypeError` would surface as a 500);
   - an unknown mode, with `INVALID_PROMOTION_MODE`.

   On success it returns the idea at `version + 1` with a `promotion` record
   (`actor`, `at`, `gate_ids`, `mode`, optional `reason`). `PromotionError`
   extends `TransitionError` so the HTTP edge can answer `422` for a rule
   refusal and `409` for an illegal move without parsing messages.

2. `transition(idea, "viable")` throws `PROMOTION_REQUIRED` before the `ALLOWED`
   lookup unless `options.restore` carries a record. The edge stays in `ALLOWED`
   because `promote()` walks it. `restore` is the revive hatch, not a second
   promotion path, so it is checked for coherence
   (`assertRestorablePromotion`): at least one `gate_ids` entry, an actor kind of
   `rule | model | human` with a non-empty `id` when present, an ISO `at` not
   after the transition, and a mode of `gates | waiver`. A failure is
   `INVALID_PROMOTION_RESTORE`. This is coherence, not provenance: an invented
   non-empty id still passes.

3. `application.ts` exposes `promote(ideaId, options)` and appends exactly one
   `idea.promoted` event (`gate_ids`, `mode`, `actor_kind`, `version`). A
   `developed` idea first walks the one legal step to `verifying`, so the gate
   refusal is the answer a caller gets rather than "illegal transition".
   `compileBrief` promotes through the same function instead of transitioning,
   so the explicit path and the brief path cannot diverge. `reviveIdea` restores
   the record the parked row left in its history; a parked promoted row whose
   history has no record is refused rather than given a fabricated one.

4. `packages/core/src/types.ts` gains `Promotion`, `PromotionActor` and
   `PromotionMode`, generated from the schema definition so the enum names cannot
   drift. The nullable `promotion` field is readable on old rows; nothing is
   backfilled.

## What this tip claims

The rule and the structural condition ship together: `promote()` is the only
writer of `viable`, `transition()` refuses a bare move to it, and the root
conditional in `data/schemas/idea.schema.json` requires `promotion` exactly
while a row is `viable`/`briefed` and forbids it elsewhere. A bare
`store.putIdea({...idea, status: "viable"})` is therefore refused by
`assertValid`, and the invariant ledger records `promotion` as `enforced`
(slice C, `#599`).

A row written before `#158` is readable but carries no record. Every write that
would otherwise rebuild it is guarded:

- `applyAssumptionDecision` refuses with `PROMOTION_REQUIRED` naming the repair,
  instead of letting the store answer `400 SCHEMA_INVALID` for a row the caller
  did not create;
- `compileBrief` refuses with the same code;
- `promote()` is the repair. On a legacy `viable`/`briefed` row with no record it
  records the promotion now, from the gate results the store already holds,
  keeps the status, and appends one `idea.promoted` event. Any other row is
  refused with `REPAIR_NOT_APPLICABLE`, so this is not a second promotion path.

The repair records the human who ran it and the gates as they stand *now*; it
does not reconstruct what the old writer believed at the time, and this record
does not claim it does.

## Consequences

- The promotion rule has a production caller and a named refusal for every way
  it can fail. A regression test pins the refusal at `transition()` and the
  success path through `application.promote()`.
- A legacy `viable`/`briefed` row with no record is readable, refuses an
  assumption decision and a compile with `PROMOTION_REQUIRED` (not a schema
  error), and is repaired in product by `promote`: the record is written now,
  the status stays, and one `idea.promoted` event explains the change.
- The record answers who promoted an idea and on which gates, but it does not
  prove the gates were honest. Gate decisions remain the place where evidence is
  judged, and the schema check remains structural.
- `#598` can expose `promote()` without changing the rule, and `#599` can add the
  conditional without changing the writer.
