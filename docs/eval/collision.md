# Collision baseline

Novelty reporting only said "collision" or "not found". This document records
the first measured baseline for that claim: how many of the collisions we know
about the engine finds, how often it calls a distinct pair a collision, and how
much of the corpus was never examined.

Command (from the repository root):

```sh
pnpm latent eval collisions --json
# or the same numbers as a document:
pnpm latent eval collisions --format md
```

## Baseline at `0281f49d`

| Measure | Value | Wilson 95 % |
|---|---|---|
| Labelled pairs | 36 | — |
| Checked pairs (`n`) | 36 | — |
| Recall | 0.714 (10 / 14) | [0.454, 0.883] |
| False-positive rate | 0.000 (0 / 22) | [0.000, 0.149] |
| Unchecked share | 0.000 | — |

The four misses are the same failure on four different cases:

| Candidate | Prior | Kind | Expected | Actual |
|---|---|---|---|---|
| `cand_ambitious` | `pa_paper-strip` | interface | collision | distinct |
| `cand_002-ambitious` | `pa_002-prior-2` | interface | collision | distinct |
| `cand_003-ambitious` | `pa_003-prior-2` | interface | collision | distinct |
| `cand_004-ambitious` | `pa_004-prior-2` | interface | collision | distinct |

That is a real limitation, not a labelling mistake: `projectHits` returns as
soon as the prior states a different mechanism, so an *interface-only* collision
(a shared readout or sample format with a different mechanism) is never
reported. This card measures the gap; it does not change the collision
algorithm (#177 owns correctness).

## Where the labels come from

`data/eval/collision-labels.json` holds one row per `(replay case, candidate,
prior-art)` pair — 36 rows from the four cases in
`data/replay/fixtures/valid/`. Each row carries:

- `case`, `candidate`, `prior_id` — the traceability key;
- `label: "collision" | "distinct"` and `kind: "mechanism" | "interface" |
  "sequence"` — the judgement and the axis it was made on;
- `evidence` — the case file and the prior-art URL the row was judged against.

A label naming a case, candidate or prior that does not exist is refused by
`latent eval collisions` and by the test suite: a fabricated citation is not a
measurement. The cases themselves are illustrative, so this baseline is a
harness number, not a claim about the literature.

## Intervals and unchecked pairs

The rates carry Wilson 95 % intervals because 14 positives and 22 negatives are
small: the recall interval is wide, and a PR that moves recall by one pair
should be read against that width. `unchecked_share` is separate from both
rates: a prior the pipeline never examined (no source, adapter skip) is counted
there and is kept out of the checked denominator. "Not examined" never counts
as "examined and found distinct" — that rule is enforced in
`packages/novelty/src/metrics.ts` and covered by
`packages/novelty/test/collision-metrics.test.ts`.

## Moving the baseline

- A new replay case adds its pairs to the label file; the suite refuses a label
  that references a case it did not read.
- A change to the collision engine that finds an interface-only collision moves
  recall up; the four rows above are the ones to watch.
- Uploading the report elsewhere is not part of this command: it prints one
  envelope on stdout and writes nothing.
