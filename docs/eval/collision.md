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

The labelled set is 36 pairs from the four illustrative replay cases, with 12
pairs per case (three candidates against four prior records). At this revision:

| metric | value | 95% interval |
|---|---|---|
| labelled pairs | 36 | — |
| checked pairs (`n`) | 36 | — |
| recall | 0.714 | 0.454–0.883 |
| false-positive rate | 0 | 0–0.149 |
| unchecked share | 0 | — |

The four misses are all the ambitious variant against an interface-only prior:
the engine reports `distinct` where the label says the prior carries the
candidate's interface. Each miss names its prior-art evidence in the output, so
a reader can check the label rather than trust the rate.

The numbers move with the engine and the label set. Re-run the command after a
collision or prior-art change; the checked denominator is printed next to the
rate so a smaller sample cannot look like a better one.
