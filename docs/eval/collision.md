# Collision baseline

`latent eval collisions` measures whether the collision engine finds the
collisions the labelled set says are there. The labels are ground truth; the
engine's `collisionReport` is the prediction. A pair the run never examined
(a candidate with no report, or a prior the adapter skipped) is counted in
`unchecked_share` and kept out of the checked denominator: not examined is not
examined-and-distinct.

## Command

```sh
latent eval collisions --labels data/eval/collision-labels.json --json
latent eval collisions --labels data/eval/collision-labels.json --format md
```

`--cases` defaults to `data/replay/fixtures/valid`. A label that names a case,
candidate or prior that does not exist is refused as `INVALID_LABELS` (exit
`1`); the file is not measured around.

## Baseline

The labelled set is 36 pairs from the four illustrative replay cases, nine
pairs per case (three candidates against three prior records). Of those, 14 are
labelled `collision` and 22 are labelled `distinct`. At this revision:

| metric | value | 95% interval |
|---|---|---|
| labelled pairs | 36 | — |
| positive labels (recall denominator) | 14 | — |
| checked pairs (`n`) | 36 | — |
| recall | 0.714 | 0.454–0.883 |
| false-positive rate | 0 | 0–0.149 |
| unchecked share | 0 | — |

Recall is `10 / 14`: the engine finds ten of the fourteen labelled collisions.
The false-positive rate is `0 / 22`, over the labelled-distinct pairs. The four
misses are all the ambitious variant against an interface-only prior: the engine
reports `distinct` where the label says the prior carries the candidate's
interface. Each miss names its prior-art evidence in the output, so a reader can
check the label rather than trust the rate.

The checked denominator is not the recall denominator: a reader who divides the
four misses by `n = 36` gets `0.889`, which is not the reported recall. The
table names both so the rate can be recomputed without guessing which pairs are
positives.

The numbers move with the engine and the label set. Re-run the command after a
collision or prior-art change; the checked denominator is printed next to the
rate so a smaller sample cannot look like a better one.

## Replay suite axis

`apps/cli/src/replay-collision.ts` adapts a replay fixture to the collision engine:
each `prior_art` entry becomes a graph node with its `mechanism` and `interface`,
and each `hypothesis.statement` is the candidate mechanism. The replay type does
not carry `host` or `readout`, so those axes stay unknown; a matching mechanism
therefore produces an `interface` hit, never a full `mechanism` hit. Detection
reads neither `case.collisions` nor `case.expected_candidates`; changing a label
cannot move a hit, and the unit tests remove and mutate both to check that.

All 20 shipped cases report `collision.available: true`, split into 4
illustrative and 16 registry cases. The suite JSON and Markdown report
availability, mean precision and mean recall for each population; an empty suite
prints `collision: unavailable (0 of 0 case(s))`. The current run reports 20 of
20 available, mean precision 100.0% and mean recall 0.0%. Precision 1 uses the
empty-prediction convention when no hit survives, so it does not mean perfect
precision on a non-empty prediction set. Recall 0.0% is a miss against 24
expected labels: 2 per illustrative case and 1 per registry case. The separate
36-pair labelled baseline above has its own denominator (illustrative only) and
remains a different measurement. Collision is reported beside `passed`; it is not
a pass/fail rule and does not change the suite's exit status.
