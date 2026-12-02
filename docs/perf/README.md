# Performance and cost baselines

`pnpm bench:baseline` measures the idea loop and retrieval, and prints a table of
p50/p95 per stage. It writes JSON to `data/runtime/perf/baseline.json` by default
(that directory is git-ignored: a baseline is a number for this machine, not a
repository artefact).

```sh
pnpm bench:baseline -- --json /tmp/baseline.json --samples 5
```

## What is measured

| Stage | What runs |
|---|---|
| `capture` | `Application.capture()` — the fragment write |
| `develop` | `Application.develop()` — the offline template reconstructor, gate creation |
| `brief` | one `Application.compileBrief()` attempt on the just-developed idea. A fresh idea is blocked on its gates, so this measures the attempt a person actually pays for, not a successful compile |
| `retrieval/10`, `/100`, `/1000` | one `searchDetailed()` against a deterministic corpus of that size, over an index built once outside the timed region — index construction is set-up paid once at boot, not part of these stage numbers |

The corpus and the inputs come from `LATENT_BENCH_SEED` (default `1`, and a
value that is not a non-negative integer is refused), so two
runs with the same seed produce the same `counts` (`model_calls`,
`prompt_tokens`, `completion_tokens`, `fixture_bytes`). The benchmark makes no
network call with the default template reconstructor, and `LATENT_BENCH_OFFLINE=1`
turns that into a precondition: it refuses `LATENT_RECONSTRUCTOR=model` outright
instead of building a provider client and timing whatever the socket does.

## What is not decided here

Wall-clock numbers from a CI runner are noise. The report records them; the
**budget decision** is `packages/core/test/perf-budget.test.ts`, which feeds
`measureWithClock()` a clock the test advances by hand and asserts that a sample
over its budget raises `PERF_BUDGET_EXCEEDED` naming the stage, the p95 and the
budget.

Budgets live in `packages/core/test/support/perf-budgets.ts` with the date and
commit they were measured on. A later pull request may tighten one. Loosening one
is a decision, and the pull request that does it states why.

The current ceilings are absolute, not a multiple of one machine's p95. The same
stage varies by more than 5× across the machines that run this bench — the
`b480f8ed` run below measured `retrieval/1000` p50 at 7.3 ms, a reviewer measured
37.6 ms p50 / 69.8 ms p95 for the same corpus on the same commit. A
2×-of-local-p95 budget would therefore fail on runner noise rather than on a
regression. The price is detection power: each ceiling is between about 6.5× and
19× the slowest p95 measured so far — 6.5× for `develop`, 7.2× for
`retrieval/1000`, 19× for `retrieval/10` — so this budget catches only a
regression larger than that. On `retrieval/1000` a 10× regression of the 7.3 ms
leg is ~73 ms, well under the 500 ms ceiling; the ceiling only trips once the
regression is ~7× of the slowest measured leg (~70 ms). It is a coarse regression
tripwire, not a performance sensor. The measured p95s behind those ratios, with
the machine and commit of each run, are in
[`baseline-2026-12-02.md`](baseline-2026-12-02.md). Tightening a ceiling needs
the variance measured on each leg first, which is why it is left to a later
change.
