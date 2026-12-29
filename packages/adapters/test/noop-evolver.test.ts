import test from "node:test";
import assert from "node:assert/strict";
import { FrozenPathError } from "@latent/core";
import type { Artifact, Candidate, Dataset, Evaluation, Evolver } from "@latent/core";
import { NoopEvolver } from "../src/noop-evolver.js";

/**
 * #783: the no-op evolver is the offline fixture for the port. It proposes
 * nothing, returns a typed held-out evaluation, and refuses a frozen-path
 * candidate before the evaluation body sees it.
 */

const artifact: Artifact = {
  id: "artifact-1",
  files: [{ path: "packages/adapters/src/prompt.md", content: "base" }],
};

const dataset: Dataset = {
  id: "dataset-1",
  examples: [{ id: "example-1", input: "input", expected: "output" }],
};

function candidateWith(files: Candidate["files"]): Candidate {
  return { id: "candidate-1", artifactId: artifact.id, files };
}

test("NoopEvolver proposes nothing and evaluates offline", async () => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = (() => {
    throw new Error("network access is forbidden in this test");
  }) as typeof fetch;

  try {
    const evolver = new NoopEvolver();
    const port: Evolver = evolver;
    assert.deepEqual(await port.propose(artifact, dataset), []);
    const evaluation: Evaluation = await port.evaluate(
      candidateWith(artifact.files),
      dataset,
    );
    assert.deepEqual(evaluation, {
      candidateId: "candidate-1",
      datasetId: "dataset-1",
      passed: false,
      score: null,
      reason: "NoopEvolver does not evaluate candidates.",
    });
    assert.equal(evolver.evaluated.length, 1);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("NoopEvolver refuses a frozen-path candidate before evaluation", async () => {
  const evolver = new NoopEvolver();

  await assert.rejects(
    evolver.evaluate(
      candidateWith([
        { path: "packages/core/src/verifier.ts", content: "changed" },
      ]),
      dataset,
    ),
    (error: unknown) =>
      error instanceof FrozenPathError &&
      error.code === "FROZEN_PATH" &&
      error.violations.length === 1 &&
      error.violations[0] === "packages/core/src/verifier.ts",
  );
  assert.equal(evolver.evaluated.length, 0);
});
