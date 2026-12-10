# 0101 — one writer for `viable`: the promotion rule in core

- Status: accepted
- Date: 2026-12-09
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

3. `application.ts` routes its existing entries through the rule, without
   adding a new public promotion entry at this tip. `compileBrief` promotes
   through `state.promote` instead of transitioning to `viable`, so the brief
   path records the gate evidence the old bare transition skipped; a
   `viable`/`briefed` row that carries no record — a row written before `#158` —
   is refused by name (`PROMOTION_REQUIRED`) instead of being written back and
   failing as a store schema error. `reviveIdea` restores the record the parked
   row left in its history; a parked promoted row whose history has no record is
   refused rather than given a fabricated one.

   **Forward reference, and not a claim of this tip:** the public
   `Application.promote(ideaId, options)` method and the `idea.promoted` event
   that records it ship in the next delivery slice of `#597`. Neither exists at
   this tip; no sentence here should be read as saying that they do.

4. `packages/core/src/types.ts` gains `Promotion`, `PromotionActor` and
   `PromotionMode`, generated from the schema definition so the enum names cannot
   drift. The nullable `promotion` field is readable on old rows; nothing is
   backfilled.

## What this slice does not claim

At this tip, `store.putIdea({...idea, status: "viable"})` is still accepted by
the schema: the root conditional that requires `promotion` for `viable`/`briefed`
is `#599`. This ADR does not claim a bare `viable` is unwritable until that slice
lands. It claims the application layer has one creation path and that a
regression test pins the refusal.

## Consequences

- The promotion rule has a production caller (`compileBrief`) and a named
  refusal for every way it can fail. Regression tests pin the refusal at
  `transition()` and the success path through `state.promote()`.
- A legacy `viable` row with no record is readable but cannot be compiled: the
  compiler refuses with `PROMOTION_REQUIRED` instead of writing a row the schema
  will later reject.
- The record answers who promoted an idea and on which gates, but it does not
  prove the gates were honest. Gate decisions remain the place where evidence is
  judged, and the schema check remains structural.
- `#598` can expose `promote()` without changing the rule, and `#599` can add the
  conditional without changing the writer.
