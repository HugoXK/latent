import test from "node:test";
import assert from "node:assert/strict";
import {
  FrozenPathError,
  evaluateWithFrozenGuard,
  frozenPathViolations,
} from "../src/index.js";
import type { Candidate, Dataset } from "../src/index.js";

/** #783: the guard refuses every frozen file and absolute/root-escaping spelling. */

const REFUSED = [
  "packages/core/src/ledger.ts",
  "packages/core/src/verifier.ts",
  "packages/core/src/verifier-quantities.ts",
  "packages/core/src/existence.ts",
  "packages/core/src/gates.ts",
  "packages/core/src/state.ts",
  "packages/core/src/claim-sources.ts",
  "../head/packages/core/src/ledger.ts",
  "..\\head\\packages\\core\\src\\ledger.ts",
  "/packages/core/src/ledger.ts",
  "C:\\packages\\core\\src\\ledger.ts",
] as const;

const dataset: Dataset = {
  id: "dataset-1",
  examples: [{ id: "example-1", input: "input", expected: "output" }],
};

function candidate(paths: string[]): Candidate {
  return {
    id: "candidate-1",
    artifactId: "artifact-1",
    files: paths.map((path) => ({ path, content: "changed" })),
  };
}

for (const path of REFUSED) {
  test(`refuses ${path}`, () => {
    assert.deepEqual(frozenPathViolations([path]), [path]);
  });
}

test("normalizes and refuses only frozen surfaces", () => {
  assert.deepEqual(
    frozenPathViolations([
      "packages/core/src/ports.ts",
      "packages/adapters/src/prompt.md",
    ]),
    [],
  );
  assert.deepEqual(
    frozenPathViolations([
      "./packages/core/src/ledger.ts",
      "packages\\core\\src\\state.ts",
      "packages/core/src/gates.ts/history.json",
    ]),
    [
      "./packages/core/src/ledger.ts",
      "packages\\core\\src\\state.ts",
      "packages/core/src/gates.ts/history.json",
    ],
  );
});

test("refuses a frozen candidate before the evaluator runs", async () => {
  const frozen = candidate(["packages/core/src/ledger.ts"]);
  let evaluations = 0;

  await assert.rejects(
    evaluateWithFrozenGuard(frozen, dataset, async () => {
      evaluations += 1;
      return {
        candidateId: frozen.id,
        datasetId: dataset.id,
        passed: true,
        score: 1,
        reason: "must not run",
      };
    }),
    (error: unknown) =>
      error instanceof FrozenPathError &&
      error.code === "FROZEN_PATH" &&
      error.violations.length === 1 &&
      error.violations[0] === "packages/core/src/ledger.ts",
  );
  assert.equal(evaluations, 0);
});
