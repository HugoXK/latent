import test from "node:test";
import assert from "node:assert/strict";

import {
  PERF_BUDGETS,
  PerfBudgetExceeded,
  checkBudget,
  measureWithClock,
} from "./support/perf-budgets.js";

/** A clock the test advances by hand: no wall time, no runner noise. */
function scriptedClock(steps: number[]): () => number {
  let index = 0;
  let value = 0;
  return () => {
    const step = steps[index] ?? steps[steps.length - 1] ?? 0;
    index += 1;
    value += step;
    return value;
  };
}

test("a sample inside its budget passes", () => {
  // Each sample costs 10ms under this clock; capture's budget is 250ms.
  const stats = measureWithClock("capture", scriptedClock([10, 10, 10, 10, 10]), () => {});
  assert.equal(stats.samples, 5);
  assert.equal(stats.p95_ms, 10);
  assert.ok(stats.p95_ms < PERF_BUDGETS.capture!.p95_ms, "the default budget must admit 10ms");
});

test("a sample over its budget fails with a code, the stage, the p95 and the budget", () => {
  assert.throws(
    () => measureWithClock("retrieval_10", scriptedClock([7, 7, 7, 7, 7]), () => {}, 5, {
      ...PERF_BUDGETS,
      retrieval_10: { p95_ms: 1 },
    }),
    (error: unknown) => {
      assert.ok(error instanceof PerfBudgetExceeded);
      assert.equal(error.code, "PERF_BUDGET_EXCEEDED");
      assert.equal(error.stage, "retrieval_10");
      assert.equal(error.p95_ms, 7);
      assert.equal(error.budget_ms, 1);
      assert.match(error.message, /retrieval_10 .*p95 7ms .*1ms/);
      return true;
    },
  );
});

test("the default budgets admit the measured baseline", () => {
  // The numbers `pnpm bench:baseline` printed on 2026-12-02 for this tree; they
  // are deliberately far below the budgets so a normal machine never flakes.
  const measured = {
    capture: 20.6,
    develop: 20.4,
    brief: 1.6,
    retrieval_10: 1.5,
    retrieval_100: 1.3,
    retrieval_1000: 7.3,
  };
  for (const [stage, p95_ms] of Object.entries(measured)) {
    checkBudget(stage, { samples: 5, p50_ms: p95_ms, p95_ms });
  }
  // And the guard is not vacuous: the same stage at ten times the baseline is
  // still under budget, at a thousand times it is not.
  assert.throws(
    () => checkBudget("retrieval_1000", { samples: 5, p50_ms: 7300, p95_ms: 7300 }),
    PerfBudgetExceeded,
  );
});
