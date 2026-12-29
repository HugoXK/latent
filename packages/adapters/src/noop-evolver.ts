import { evaluateWithFrozenGuard } from "@latent/core";
import type { Candidate, Dataset, Evaluation, Evolver } from "@latent/core";

/**
 * The offline fixture for the Evolver port (#783). It proposes nothing and
 * evaluates nothing; it exists so the port and its frozen-path guard are
 * executable without a model or a network. This module is deliberately not
 * re-exported from `./index.ts`, so server and CLI startup do not load an
 * evolver.
 */
export class NoopEvolver implements Evolver {
  readonly #evaluated: Candidate[] = [];

  /** Candidates that reached the no-op evaluator; a refused one never does. */
  get evaluated(): readonly Candidate[] {
    return this.#evaluated;
  }

  async propose(): Promise<Candidate[]> {
    return [];
  }

  async evaluate(candidate: Candidate, holdout: Dataset): Promise<Evaluation> {
    return evaluateWithFrozenGuard(
      candidate,
      holdout,
      async (allowed, heldOut) => {
        this.#evaluated.push(allowed);
        return {
          candidateId: allowed.id,
          datasetId: heldOut.id,
          passed: false,
          score: null,
          reason: "NoopEvolver does not evaluate candidates.",
        };
      },
    );
  }
}
