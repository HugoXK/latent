/**
 * Budgets for the idea loop, and the decision that a sample exceeded one.
 *
 * The wall clock on a CI runner is noise, so the *numbers* come from
 * `pnpm bench:baseline` and go in a report; the *decision* is made here against
 * timings supplied by an injected clock, so it is reproducible. A budget is a
 * p95 in milliseconds for one stage; the measured p95s each ceiling was set
 * above, with the commit and the role that ran each run, are tracked in
 * `docs/perf/baseline-2026-12-02.md` (a `data/runtime` report is git-ignored and
 * must not be cited as evidence). A later pull request may tighten one, and
 * loosening one is a decision that has to be written down in the pull request
 * that does it.
 */
export interface StageStats {
  samples: number;
  p50_ms: number;
  p95_ms: number;
}

export interface PerfBudget {
  p95_ms: number;
}

export const PERF_BUDGETS: Record<string, PerfBudget> = {
  capture: { p95_ms: 250 },
  develop: { p95_ms: 250 },
  brief: { p95_ms: 50 },
  retrieval_10: { p95_ms: 100 },
  retrieval_100: { p95_ms: 200 },
  retrieval_1000: { p95_ms: 500 },
};

export class PerfBudgetExceeded extends Error {
  readonly code = "PERF_BUDGET_EXCEEDED";
  readonly stage: string;
  readonly p95_ms: number;
  readonly budget_ms: number;

  constructor(stage: string, p95_ms: number, budget_ms: number) {
    super(
      `PERF_BUDGET_EXCEEDED: ${stage} p95 ${p95_ms}ms exceeds the ${budget_ms}ms budget`,
    );
    this.name = "PerfBudgetExceeded";
    this.stage = stage;
    this.p95_ms = p95_ms;
    this.budget_ms = budget_ms;
  }
}

export function checkBudget(
  stage: string,
  measured: StageStats,
  budgets: Record<string, PerfBudget> = PERF_BUDGETS,
): void {
  const budget = budgets[stage];
  if (!budget) throw new Error(`no budget for stage: ${stage}`);
  if (measured.p95_ms > budget.p95_ms) {
    throw new PerfBudgetExceeded(stage, measured.p95_ms, budget.p95_ms);
  }
}

/**
 * Sample `run` with a clock the caller owns, so a test can prove the budget
 * decision without depending on how fast the machine is.
 */
export function measureWithClock(
  stage: string,
  now: () => number,
  run: () => void,
  samples = 5,
  budgets: Record<string, PerfBudget> = PERF_BUDGETS,
): StageStats {
  const timings: number[] = [];
  for (let i = 0; i < samples; i += 1) {
    const start = now();
    run();
    timings.push(now() - start);
  }
  const sorted = [...timings].sort((a, b) => a - b);
  const at = (q: number) => sorted[Math.min(sorted.length - 1, Math.floor(q * sorted.length))] ?? 0;
  const stats: StageStats = {
    samples: sorted.length,
    p50_ms: at(0.5),
    p95_ms: at(0.95),
  };
  checkBudget(stage, stats, budgets);
  return stats;
}
