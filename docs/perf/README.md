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

Budgets live in `packages/core/test/support/perf-budgets.ts`. The measured p95s
each ceiling was set above, with the commit and the role that ran each run, are in
[`baseline-2026-12-02.md`](baseline-2026-12-02.md); a `data/runtime` report is
git-ignored and is not cited as evidence. A later pull request may tighten one.
Loosening one is a decision, and the pull request that does it states why.

The current ceilings are absolute, not a multiple of one host's p95. The same
stage varies by more than 5× across the hosts that run this bench — one recorded
leg measured `retrieval/1000` p95 at 7.3 ms, a reviewer measured 37.6 ms p50 /
69.8 ms p95 for the same corpus, and a loaded host produced a 143.1 ms `develop`
p95. A 2×-of-local-p95 budget would therefore fail on host noise rather than on a
regression. The price is detection power: against the slowest p95 observed for
each stage, the floor is about 1.7× for `develop`, 4.2× for `capture`, 7.2× for
`retrieval/1000` and up to 19× for `retrieval/10`, so a regression smaller than
that is not caught. On `retrieval/1000` a 10× regression of the 7.3 ms leg is
~73 ms, well under the 500 ms ceiling; the ceiling only trips near 7× of the
slowest observed leg. `develop` is the tightest: 250 ms sits 1.7× above a
143.1 ms observation, and stays there because a ceiling near that observation
would trip on the same host noise; the accepted cost is that a `develop`
regression from its typical 21–43 ms to anything below 250 ms is not caught. It
is a coarse regression tripwire, not a performance sensor. Tightening a ceiling
needs a pinned host and the variance measured on each leg first, which is why it
is left to a later change.
