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
  "cases": 4,
  "agreement": 1,
  "wilson": { "point": 1, "low": 0.51, "high": 1 },
  "disagreements": [],
  "illustrative": 4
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

Four illustrative cases agreeing 4/4 is the natural first reading of this report,
and it is also the reading that misleads: `[0.51, 1]` says the suite cannot
distinguish "always right" from "right half the time". Printing the interval in the
same line as the percentage is the whole difference between a measurement and a
claim, which is what `#192` asked for.
