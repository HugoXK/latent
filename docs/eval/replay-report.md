# The replay report

`latent eval report --suite <dir> [--format json|md]` runs the same suite as
`latent eval replay --cases <dir>` and reads it as a rate with a confidence
interval instead of a list. The run is shared (`loadSuite` in
`apps/cli/src/index.ts`), so the report can never be computed over a different set
of cases than the replay it summarises.

## What it prints

```json
{
  "suite": "data/replay/fixtures/valid",
  "cases": 20,
  "agreement": 0.9,
  "wilson": { "point": 0.9, "low": 0.699, "high": 0.972 },
  "disagreements": [
    {
      "case_id": "replay_igem-illustrative-003",
      "misses": [
        {
          "case_id": "replay_igem-illustrative-003",
          "axis": "gate",
          "expected": "agreement >= 0.75",
          "actual": "agreement 0.67 over 6 gate(s)"
        }
      ]
    }
  ],
  "illustrative": 4,
  "gate": {
    "available_cases": 20,
    "compared_cases": 20,
    "compared": 56,
    "mean_agreement": 0.95
  },
  "collision": {
    "cases": 20,
    "available_cases": 20,
    "mean_precision": 1,
    "mean_recall": 0,
    "illustrative": {
      "cases": 4,
      "available_cases": 4,
      "mean_precision": 1,
      "mean_recall": 0
    },
    "registry": {
      "cases": 16,
      "available_cases": 16,
      "mean_precision": 1,
      "mean_recall": 0
    }
  }
}
```

- **`agreement` is `passed / cases`.** A case agrees only when it has no named
  miss; the field comes from the misses rather than from a second `passed` flag,
  so there is one source of truth. `cases: 0` reports `agreement: 0` with
  `wilson: {point: 0, low: 0, high: 1}` — "no information", not a confident zero.
- **The interval is the calibration one.** `wilsonInterval()` in
  `packages/core/src/calibration.ts` is reused rather than copied: two copies of a
  formula drift, and a report that disagrees with the reliability diagram about the
  same four cases is worse than no report. It is the Wilson score interval at 95%,
  which stays inside `[0, 1]` and widens as the sample shrinks — `4/4` is
  `[0.51, 1]`, not `[1, 1]`.
- **`disagreements` carries both sides.** Each entry is
  `{case_id, misses: [{axis, expected, actual}]}`, the same `ReplayMiss` the suite
  already produces. Nothing about the replay judgement is re-made here; that is the
  card's stated non-goal.
- **`illustrative` counts demo cases.** They are counted in the rate and named
  beside it, so a reader can discount them instead of discovering later that most
  of the sample was illustrative.
- **`gate` is the gate axis, not a second pass rate.** `available_cases` counts
  cases whose gate run was available, whether or not any label matched;
  `compared_cases` counts those with at least one compared verdict. It also
  reports the total compared verdicts and the unweighted mean of each compared
  case's agreement. The shipped suite has 20 available cases, 20 compared
  cases, 56 comparisons and mean agreement 95.0%. The suite carries 120
  held-out labels, but only 56 compare: 64 labels (`sequence`, `documentation`,
  `usage`, `chassis`, 16 each) name keys `vertical.gates` does not define and
  are never compared. The full label distribution is 72 `pass`, 48 `unknown`,
  0 `fail`, with at least one `unknown` in every case. The 16 registry cases
  are not panel-scored, and the 18/20 case pass rate is not v0.3 gate evidence.
- **`collision` reports availability and scores, split by population.**
  Availability counts `collision.available === true`; means are over non-null
  values. The shipped suite reports 20 of 20 available (4 illustrative, 16
  registry), mean precision 100.0% and mean recall 0.0%. Precision 1 follows the
  empty-prediction convention when actual hits are empty; recall 0.0% is a real
  miss against 24 expected labels. The separate 36-pair labelled baseline is
  illustrative-only and is not the same measure. Collision is not a pass/fail
  rule and does not affect `passed` or the exit code.
- **The report is not a gate.** It exits `0` with disagreements: every gate that
  should refuse a brief already exists, and a second exit code here would make
  `eval report` a merge blocker nobody asked for.

## What it does not do

- It does not fetch prior art or write fixtures. `#192`'s AC2 wants sixteen real
  cases; inventing them would be fabricated evidence, so they are `#192b`.
- It does not compare two campaigns. A before/after report needs two runs and a
  paired test; the interval here answers "how much does this suite support", not
  "did the change help".

## Why the interval is in the number line, not a footnote

A four-case sample agreeing 4/4 is the natural first reading of this report,
and it is also the reading that misleads: `[0.51, 1]` says the suite cannot
distinguish "always right" from "right half the time". Printing the interval in the
same line as the percentage is the whole difference between a measurement and a
claim, which is what `#192` asked for.
