import assert from "node:assert/strict";
import test from "node:test";

import {
  summarizeReplaySuite,
  wilsonInterval,
  type SuiteReportInput,
} from "../src/replay-report.js";

/**
 * `#192a`: the expert-panel report. The card asks for an agreement number, the
 * per-case disagreements with their reasons, and a Wilson 95% interval — so that
 * "80% agreement over 5 cases" is printed with the interval that says how little
 * five cases prove.
 *
 * The red half at the unbroken tip: `replay-report.js` does not exist, so this
 * file cannot even be imported.
 */

/** A case with the fields the report reads, so a synthetic suite is readable. */
function replayCase(
  id: string,
  options: { passed?: boolean; agreement?: number; misses?: Array<{ axis: string; expected: string; actual: string }> } = {},
) {
  const misses = (options.misses ?? []).map((miss) => ({ case_id: id, ...miss }));
  return {
    case_id: id,
    passed: options.passed ?? misses.length === 0,
    misses,
    gate: {
      available: options.agreement !== undefined,
      agreement: options.agreement ?? null,
      compared: options.agreement !== undefined ? 3 : 0,
    },
  };
}

function suite(cases: ReturnType<typeof replayCase>[]): SuiteReportInput {
  const misses = cases.flatMap((entry) => entry.misses);
  return {
    suite: "synthetic",
    cases,
    misses,
    totals: {
      cases: cases.length,
      passed: cases.filter((entry) => entry.passed).length,
      failed: cases.filter((entry) => !entry.passed).length,
    },
  };
}

test("wilson gives the interval, not the point estimate", () => {
  const none = wilsonInterval(0, 10);
  assert.equal(none.point, 0);
  assert.equal(none.low, 0, "a zero count still has a lower bound of zero");
  assert.ok(Math.abs(none.high - 0.2775) < 0.001, `high was ${none.high}`);

  const half = wilsonInterval(5, 10);
  assert.ok(Math.abs(half.low - 0.2366) < 0.001, `low was ${half.low}`);
  assert.ok(Math.abs(half.high - 0.7634) < 0.001, `high was ${half.high}`);

  const empty = wilsonInterval(0, 0);
  assert.deepEqual(empty, { point: 0, low: 0, high: 1 }, "no cases is no information");
});

test("agreement is the pass rate, with its interval", () => {
  const report = summarizeReplaySuite(
    suite([
      replayCase("a"),
      replayCase("b"),
      replayCase("c"),
      replayCase("d", { misses: [{ axis: "gate", expected: "pass", actual: "fail" }] }),
    ]),
  );

  assert.equal(report.agreement, 0.75);
  assert.equal(report.cases, 4);
  assert.equal(report.disagreements.length, 1);
  assert.equal(report.wilson.point, 0.75);
  assert.ok(report.wilson.low < 0.75 && report.wilson.high > 0.75);
});

test("a disagreement names both sides and the reason, per case", () => {
  const report = summarizeReplaySuite(
    suite([
      replayCase("case_1", {
        misses: [
          { axis: "gate", expected: "agreement >= 0.67", actual: "agreement 0.33 over 3 gate(s)" },
        ],
      }),
      replayCase("case_2", {
        misses: [
          { axis: "claims", expected: "no unsupported claim", actual: "2 unsupported of 5" },
          { axis: "candidate", expected: "seed candidate recovered", actual: "best overlap 0.20" },
        ],
      }),
    ]),
  );

  assert.deepEqual(
    report.disagreements.map((entry) => [entry.case_id, entry.misses.length]),
    [
      ["case_1", 1],
      ["case_2", 2],
    ],
  );
  assert.equal(report.disagreements[1]?.misses[0]?.expected, "no unsupported claim");
});

test("an illustrative case is counted but flagged, not silently mixed in", () => {
  const report = summarizeReplaySuite(
    suite([
      { ...replayCase("real_1"), illustrative: false },
      { ...replayCase("demo_1"), illustrative: true },
    ]),
  );

  assert.equal(report.cases, 2);
  assert.equal(report.agreement, 1);
  assert.equal(report.illustrative, 1, "the count a reader needs to discount the rate");
});

test("no cases reports no rate instead of a confident one", () => {
  const report = summarizeReplaySuite(suite([]));

  assert.equal(report.cases, 0);
  assert.equal(report.agreement, 0);
  assert.equal(report.wilson.high, 1, "an empty suite cannot support a rate");
  assert.equal(report.disagreements.length, 0);
});
