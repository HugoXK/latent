# 0109 — Four collision labels are distinct under #177

- Status: accepted (T2; a PASS at the tip is the gate)
- Date: 2026-12-28
- Owner: HugoXK
- Issue: #760
- Decision owner: Latent Dev 1 for #760, applying #177 and ADR 0047

## Context

The 36-pair labelled baseline in
[`data/eval/collision-labels.json`](../../data/eval/collision-labels.json) had
four pairs labelled `collision` with `kind: interface` where the engine returned
`distinct`:

| case | candidate / prior | candidate mechanism | prior mechanism | candidate interface | prior interface |
|---|---|---|---|---|---|
| 001 | `cand_ambitious` / `pa_paper-strip` | `arsenic-responsive repressor` | `colorimetric paper strip` | `soil bacterium, field colorimetric readout` | `water sample, naked eye` |
| 002 | `cand_002-ambitious` / `pa_002-prior-2` | `RNA thermosensor` | `cell-free paper strip` | `paper strip` | `colorimetric water sample` |
| 003 | `cand_003-ambitious` / `pa_003-prior-2` | `modular plasmid toolkit` | `selection marker` | `antibiotic-free maintenance` | `plasmid maintenance` |
| 004 | `cand_004-ambitious` / `pa_004-prior-2` | `microbial consortium` | `methane oxidation` | `landfill cover soil` | `landfill cover soil` |

In all four, the prior states a mechanism different from the candidate's. Under
[`docs/novelty.md`](../novelty.md) and
[ADR 0047](0047-collision-semantics.md), `interface` means "the mechanism
collides, but the host/readout/sample differs". A different mechanism is
`novel`; [`collision.test.ts`](../../packages/novelty/test/collision.test.ts)
pins `a different mechanism is novel`, and `projectHits` in
[`collision.ts`](../../packages/novelty/src/collision.ts) returns before it
compares the other axes. The four labels therefore asserted a collision that
the documented semantics do not define. The engine was correct; the labels were
the defect.

The `metrics.ts` header calls a pair `collision` when the prior carries "the
candidate's mechanism or interface". That sentence is not a second,
interface-only rule: the label kinds are `mechanism` and `interface`, and the
`docs/novelty.md` table defines `interface` as a mechanism collision with a
different host/readout/sample. Reading it as interface-only would contradict
`matched` and the `a different mechanism is novel` test. The labels'
`kind: interface` records the kind they claimed; the verdict is `distinct`.

The replay fixtures' own `collisions` notes are a separate expectation. They are
not changed here. The replay-suite axis in
[`docs/eval/collision.md`](../eval/collision.md) still reports its own 24
expected labels; #760 reconciles the labelled baseline, not that axis.

## Decision

Correct the four labels to `distinct` in
`data/eval/collision-labels.json`. Keep `kind: interface` on each row so it
still records the axis the pair was judged on; `label` is the verdict. The
`evidence` string now names the fixture pointer and the candidate and prior
mechanism/interface values. Do not change
[`collision.ts`](../../packages/novelty/src/collision.ts), the fixtures, or the
replay-suite wiring.

After the correction the labels are 10 `collision` and 26 `distinct`. The
command reports:

| metric | before #760 | after #760 |
|---|---|---|
| labelled pairs | 36 | 36 |
| positive labels | 14 | 10 |
| checked pairs (`n`) | 36 | 36 |
| recall | 10/14 = 0.714 | 10/10 = 1.000 (95% CI 0.722–1.000) |
| false-positive rate | 0/22 | 0/26 (95% CI 0–0.129) |
| unchecked share | 0 | 0 |
| misclassified pairs | 4 | 0 |

The denominators move because four positives become negatives; no engine
prediction changed. The issue text's `0/22` is the pre-correction negative
denominator; the post-correction measurement is `0/26`.

## Alternatives

- **Treat same-interface/different-mechanism as an `interface` hit.** Rejected:
  it contradicts #177, the `docs/novelty.md` table, and the
  `a different mechanism is novel` contract. It would also redefine `matched`,
  which the metrics use as the engine's collision claim. That is a separate
  semantics decision, not this label reconciliation.
- **Leave the labels and accept `10/14`.** Rejected: the metric would encode a
  claim the documented semantics and the engine's test reject.
- **Delete the four labels.** Rejected: it would lose traceability and drop the
  checked pairs from 36 to 32. The issue asks for every pair to be reconciled.
- **Change the fixture `collisions` notes.** Rejected: the fixtures are
  illustrative and the issue explicitly leaves their content out of scope.

## Consequences

- The labelled baseline's ground truth is corrected; the engine is unchanged.
  Recall rises from 0.714 to 1.000 only because four unsupported positives leave
  the positive set. The checked set remains all 36 pairs.
- [`docs/eval/collision.md`](../eval/collision.md), `README.md` and
  `README.zh.md` report the corrected baseline. The historical release notes in
  `CHANGELOG.md` keep the numbers they shipped.
- The replay-suite axis still reports 0.0% recall against its 24 expected labels.
  That is a different measurement and is not changed by this record.
- Four new tests pin each corrected label and its field-level evidence; the CLI
  baseline test pins 10/10 recall, 0/26 false positives and no misclassified
  pairs. The Markdown escaping test now flips one label to create a miss.
- No runtime code, schema, migration, or frozen path changes. The issue carries
  a T2 risk label; the diff is the labelled baseline, tests and docs. No owner
  approval beyond the issue review and the PASS at the tip is required.

## Risk and rollback

The change is data, tests and documentation. Reverting the four label rows and
the matching docs/tests restores the old measurement; there is no migration or
runtime compatibility surface. The risk is that a future reader treats the
corrected labels as an engine improvement: the ADR and the before/after table
state that the four pairs were mislabelled. If the collision semantics later
allow interface-only matches, those labels would need to be revisited in the
same change that changes the rule.

## Reconsider when

- #177 or ADR 0047 changes so a same-interface/different-mechanism prior can be
  a collision. Relabel in that change and update the metric definition together.
- The illustrative fixtures' `collisions` expectations are promoted into the
  labelled set. Reconcile that set explicitly rather than mixing the two
  denominators.
