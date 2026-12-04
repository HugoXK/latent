import test from "node:test";
import assert from "node:assert/strict";
import { calibration, calibrationFromOutcomes, wilsonInterval } from "../src/calibration.js";
import { observationsFromOutcomes } from "../src/priors.js";
import type { CalibrationRecord } from "../src/calibration.js";

function record(
  idea: string,
  confidence: number,
  success: boolean,
  decidedAt: string | null = "2026-11-20T00:00:00.000Z",
  predictedAt: string | null = "2026-11-19T00:00:00.000Z",
): CalibrationRecord {
  return {
    idea_id: idea,
    confidence,
    success,
    decided_at: decidedAt,
    predicted_at: predictedAt,
  };
}

test("duplicate outcomes count once", () => {
  const report = calibration([
    record("idea_a", 0.8, true, "2026-11-20T00:00:00.000Z"),
    record("idea_a", 0.8, false, "2026-11-21T00:00:00.000Z"),
    record("idea_a", 0.8, false, "2026-11-22T00:00:00.000Z"),
  ]);
  assert.equal(report.n, 1);
  assert.equal(report.bins.reduce((sum, bin) => sum + bin.n, 0), 1);
  // The earliest decision is the one calibrated: 2026-11-20, success true.
  assert.equal(report.bins[0]?.observed, 1);
});

test("a backdated decision is excluded and counted", () => {
  const report = calibration([
    record("idea_a", 0.8, true, "2026-11-18T00:00:00.000Z", "2026-11-19T00:00:00.000Z"),
    record("idea_b", 0.8, true, "2026-11-20T00:00:00.000Z"),
  ]);
  assert.equal(report.n, 1);
  assert.equal(report.excluded_backdated, 1);
});

test("an unparseable timestamp is excluded rather than guessed", () => {
  const report = calibration([
    record("idea_a", 0.8, true, "not-a-date", "2026-11-19T00:00:00.000Z"),
    record("idea_b", 0.8, false, null, "2026-11-19T00:00:00.000Z"),
  ]);
  assert.equal(report.n, 0);
  assert.equal(report.excluded_backdated, 2);
  assert.deepEqual(report.bins, []);
});

test("bins carry a mean confidence, an observed rate and a Wilson interval", () => {
  const report = calibration(
    [
      record("idea_a", 0.7, true),
      record("idea_b", 0.7, true),
      record("idea_c", 0.7, false),
      record("idea_d", 0.7, true),
      record("idea_e", 0.7, false),
    ],
    { bins: 5 },
  );
  assert.equal(report.bins.length, 1);
  const bin = report.bins[0]!;
  assert.equal(bin.n, 5);
  assert.equal(bin.confidence, 0.7);
  assert.equal(bin.observed, 0.6);
  assert.equal(bin.low_sample, false);
  assert.ok(bin.ci[0] < 0.6 && bin.ci[1] > 0.6);
});

test("a bin under five samples is flagged and its interval is not widened by an empty neighbour", () => {
  const report = calibration([record("idea_a", 0.1, true), record("idea_b", 0.9, false)]);
  assert.equal(report.bins.length, 2);
  for (const bin of report.bins) {
    assert.equal(bin.low_sample, true);
    assert.ok(bin.ci[0] >= 0);
    assert.ok(bin.ci[1] <= 1);
  }
});

test("brier is rounded to three decimals", () => {
  const report = calibration([
    record("idea_a", 0.8, true),
    record("idea_b", 0.2, false),
  ]);
  // ((0.8-1)^2 + (0.2-0)^2) / 2 = 0.04
  assert.equal(report.brier, 0.04);
});

test("the empty set is a report, not an error", () => {
  const report = calibration([]);
  assert.deepEqual(report, {
    n: 0,
    excluded_backdated: 0,
    excluded_unlabelled: 0,
    brier: 0,
    bins: [],
  });
});

test("wilson brackets a small sample without leaving [0,1]", () => {
  assert.deepEqual(wilsonInterval(0, 0), [0, 1]);
  const [low, high] = wilsonInterval(1, 1);
  assert.ok(low > 0 && low < 1);
  assert.equal(high, 1);
  const [l0, h0] = wilsonInterval(0, 5);
  assert.equal(l0, 0);
  assert.ok(h0 > 0 && h0 < 1);
});

test("a confidence outside [0,1] is rejected, not clamped", () => {
  assert.throws(
    () => calibration([record("idea_a", 1.2, true)]),
    (error: unknown) => (error as Error).message.includes("confidence"),
  );
});

function state(
  variables: Record<string, { confidence: number; updated_at?: string }>,
  updatedAt = "2026-11-19T00:00:00.000Z",
) {
  return { variables, updated_at: updatedAt };
}

test("an answered variable is the unit: one idea with k answers is k records", () => {
  const report = calibrationFromOutcomes(
    [{ idea_id: "idea_a", realised_success: true, decided_at: "2026-11-20T00:00:00.000Z" }],
    new Map([
      [
        "idea_a",
        state({
          budget: { confidence: 0.9 },
          team: { confidence: 0.5 },
        }),
      ],
    ]),
  );
  assert.equal(report.n, 2);
  assert.deepEqual(
    report.bins.map((bin) => bin.n),
    [1, 1],
  );
});

test("three outcomes for one idea against one answer is one record", () => {
  const report = calibrationFromOutcomes(
    [
      { idea_id: "idea_a", realised_success: true, decided_at: "2026-11-20T00:00:00.000Z" },
      { idea_id: "idea_a", realised_success: false, decided_at: "2026-11-21T00:00:00.000Z" },
      { idea_id: "idea_a", realised_success: false, decided_at: "2026-11-22T00:00:00.000Z" },
    ],
    new Map([["idea_a", state({ budget: { confidence: 0.9 } })]]),
  );
  assert.equal(report.n, 1);
  assert.equal(report.bins[0]?.observed, 1);
});

test("the adapter agrees with observationsFromOutcomes on a labelled idea", () => {
  const outcomes = [
    { idea_id: "idea_a", realised_success: true, decided_at: "2026-11-20T00:00:00.000Z" },
    { idea_id: "idea_b", realised_success: false, decided_at: "2026-11-21T00:00:00.000Z" },
  ];
  const states = new Map([
    ["idea_a", state({ budget: { confidence: 0.9 } })],
    ["idea_b", state({ budget: { confidence: 0.4 } })],
  ]);
  const questions = [{ id: "q.budget", variable: "budget", prompt: "Budget?", blocking: true }];
  const constraints = new Map(
    [...states.entries()].map(([id, value]) => [
      id,
      {
        version: 1,
        vertical: "igem",
        unknowns: [],
        blocking_unknowns: [],
        variables: value.variables,
      },
    ]),
  );
  const observations = observationsFromOutcomes(
    outcomes,
    constraints as never,
    questions as never,
  );
  const report = calibrationFromOutcomes(outcomes, states);
  assert.equal(report.n, observations.length);
});

test("an outcome without a realised_success is not counted as a failure", () => {
  const report = calibrationFromOutcomes(
    [{ idea_id: "idea_a", decided_at: "2026-11-20T00:00:00.000Z" }],
    new Map([["idea_a", state({ budget: { confidence: 0.9 } })]]),
  );
  assert.equal(report.n, 0);
  assert.equal(report.excluded_unlabelled, 1);
  assert.equal(report.excluded_backdated, 0);
});

test("a record with no predicted_at is counted: nothing to check it against", () => {
  const report = calibration([
    { idea_id: "idea_a", confidence: 0.8, success: true, decided_at: "2026-11-20T00:00:00.000Z" },
  ]);
  assert.equal(report.n, 1);
  assert.equal(report.excluded_backdated, 0);
});

test("an unparseable predicted_at is excluded, not counted", () => {
  const report = calibration([
    {
      idea_id: "idea_a",
      confidence: 0.8,
      success: true,
      decided_at: "2026-11-20T00:00:00.000Z",
      predicted_at: "not-a-date",
    },
  ]);
  assert.equal(report.n, 0);
  assert.equal(report.excluded_backdated, 1);
});
