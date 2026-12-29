# 0051 — Calibration measures the first decision, per answered variable

- Status: proposed (T2; a PASS at the tip is the gate); the CLI read path is superseded by 0107, but the HTTP `/v1/calibration` path and the scoring rules still stand
- Date: 2026-12-05
- Issue: #196 (Wave 6, G7)
- Numbering: `0049` is `#205`'s observability record; `0050` is `#404`'s
gate-verdict-quality record, merged before this one.

## Context

> **0107 update (2026-12-20):** `latent eval calibration` now reads the durable
> `calibration_records` ledger described in 0107; it no longer derives its
> confidence/outcome pairs from `constraint_states` and `outcomes`. The HTTP
> `/v1/calibration` path still follows this record. The dedupe, backdating and
> Wilson rules here still govern both readers; the pair reader uses the
> prediction id as its key because the `Calibrator` port has no answered-variable
> field.

`packages/core/src/priors.ts` already turned outcomes into prior observations,
but nothing measured whether the confidence we published matched what happened.
The card asked for that measurement and named three conventions: dedupe,
backdating and intervals. Writing them down here matters because two of them cannot be read off
the card, and one of them contradicts an existing reader.

The stored data decides the shape. `outcome.schema.json` has no confidence field
(`required: ["id", "idea_id", "decision", "decided_at"]`, `additionalProperties:
false`), so the reliability curve's x-axis cannot come from the outcome row. The
confidence a project actually committed to lives one level up, on the answered
variable: `ConstraintVariable`'s `.confidence` (`packages/core/src/constraints.ts:5-11`,
`required: ["value", "confidence", "source"]` in `constraint-state.schema.json`).
So calibration reads outcomes for the label and constraint states for the
confidence, and no schema changes.

## Decision

1. **The observation is `(idea, answered variable)`, not the idea.** `n` counts
   observations. This is the only unit under which AC5's "the counts agree"
   can hold: `observationsFromOutcomes` (`packages/core/src/priors.ts:91`) yields one observation
   per answered variable of a decided idea, so an idea-level `n` would be lower
   than that count as soon as an idea answers a second question.

2. **Dedupe keeps the first decision.** `outcomes` is append-only, so a corrected
   idea has several rows. Calibration scores the earliest `decided_at`; ties keep
   the caller's first entry so the result is stable. `packages/core/src/priors.ts:88-99` (`decided_at`) makes the
   opposite choice — "a correction is a newer outcome: the newest `decided_at`
   wins" — and both are deliberate:
   - calibration asks whether *the published confidence* was right, and the
     confidence that was published belongs to the first decision;
   - priors ask what the question's distribution is *now*, for which the
     correction is the better estimate.
   The two therefore disagree on `realised_success` for a corrected idea, and
   that is recorded here rather than hidden: a future change that wants a single
   convention must change one of the two readers on purpose. Flipping calibration to
   newest-wins is a two-line change in `counted()`.

3. **Backdating excludes, it never guesses.** A record whose `decided_at` is
   before `predicted_at` is counted in `excluded_backdated` and kept out of the
   denominator, as is a `decided_at` that is missing or unparseable and a
   `predicted_at` that is present but unreadable. A record with no `predicted_at`
   at all is counted: the guard needs a prediction time, so its absence is not
   evidence of backdating. Both branches carry their own test. AC2's wording ("`decided_at` 晚于 `prediction.at`") cannot mean
   "later than the prediction" — every normal decision is later — so the
   exclusion is the direction that can admit a bad row: a decision that
   precedes the prediction it is supposed to calibrate.

4. **Intervals are Wilson, and low samples are flagged, not hidden.** Every
   non-empty bin carries a Wilson 95 % interval, which stays inside `[0, 1]` at
   `n = 1` and at `p ∈ {0, 1}` where the normal approximation does not. A bin
   under five records is flagged `low_sample`; the interval is still printed,
   because an omitted interval reads as a confident number.

5. **Brier is the mean squared error of the published confidence**, rounded to
   three decimals. It is a property of the same record set, not of the bins, so
   it cannot disagree with `n`.

## Consequences

- `latent eval calibration --format json|md` prints `{n, excluded_backdated,
  excluded_unlabelled, brier, bins:[{confidence, observed, n, ci, low_sample}]}`.
  The two exclusion counts are separate fields rather than one number with two
  meanings: `excluded_backdated` is a timestamp problem the record itself
  carries, `excluded_unlabelled` is an adapter drop (no realised outcome, or no
  constraint state). The markdown form prints both next to `n`; a reader must
  not have to subtract.
- An outcome without `realised_success`, or one whose idea has no constraint
  state, is excluded and counted: an unlabelled record is not a failure, and
  scoring it as one would make every unresolved idea look mis-calibrated.
- The measurement is only as good as the variable's confidence at decision time.
  `ConstraintVariable.updated_at` is used as `predicted_at`; a state that is
  edited after the decision will date the prediction later than it really was,
  and point 3 will exclude records it should have counted. That is the price of
  not storing an immutable confidence snapshot per outcome; adding one is the
  schema change this record declines to make.
- No product code, gate, verifier or ledger path changes; the guard is a new
  read path over data that already exists.
