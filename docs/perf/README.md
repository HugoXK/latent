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
`prompt_tokens`, `completion_tokens`, `fixture_bytes`). The template reconstructor
makes no network call; no provider key is needed.

## What is not decided here

Wall-clock numbers from a CI runner are noise. The report records them; the
**budget decision** is `packages/core/test/perf-budget.test.ts`, which feeds
`measureWithClock()` a clock the test advances by hand and asserts that a sample
over its budget raises `PERF_BUDGET_EXCEEDED` naming the stage, the p95 and the
budget.

Budgets live in `packages/core/test/support/perf-budgets.ts` with the date and
commit they were measured on. A later pull request may tighten one. Loosening one
is a decision, and the pull request that does it states why.
