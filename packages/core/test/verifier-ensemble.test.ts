import test from "node:test";
import assert from "node:assert/strict";
import {
  DeterministicClaimVerifier,
  EnsembleClaimVerifier,
  ModelClaimVerifier,
  spanHash,
} from "../src/index.js";
import type { Claim, ClaimVerification, ClaimVerifier, ModelProvider } from "../src/index.js";

const NOW = "2026-12-06T00:00:00Z";

function claim(overrides: Partial<Claim> = {}): Claim {
  return {
    id: "clm_ensemble0001",
    text: "The limit of detection is 10 ng/mL.",
    status: "verified",
    confidence: 0.86,
    confidence_basis: "A",
    sources: [
      {
        kind: "paper",
        url: "https://example.org/paper",
        span: "the limit of detection was 10 ng/mL",
        accessed_at: NOW,
      },
    ],
    ...overrides,
  };
}

class FakeModel implements ModelProvider {
  constructor(private readonly text: string) {}
  async complete(): Promise<{ text: string }> {
    return { text: this.text };
  }
  async embed(input: string[]): Promise<number[][]> {
    return input.map(() => [0, 0, 0]);
  }
}

class Throwing implements ClaimVerifier {
  async verify(): Promise<ClaimVerification> {
    throw new Error("provider timeout");
  }
}

function ensemble(...signals: Array<[string, ClaimVerifier]>) {
  return new EnsembleClaimVerifier({
    now: () => NOW,
    signals: signals.map(([name, verifier]) => ({ name, verifier })),
  });
}

// #182 AC2: the model signal is required, and an error is not a pass.
test("an ensemble where every signal agrees is supported once", async () => {
  const verifier = ensemble(
    ["deterministic", new DeterministicClaimVerifier({ now: () => NOW })],
    ["model", new ModelClaimVerifier(new FakeModel('{"supported": true, "reason": "the span states the limit"}'), { now: () => NOW })],
  );
  const result = await verifier.verify(claim());
  assert.equal(result.supported, true);
  assert.equal(result.verifier, "verifier-ensemble-v1");
  assert.equal(result.claim_id, "clm_ensemble0001");
  assert.match(result.reason, /agreement/);
  assert.equal(result.span_hash, spanHash("the limit of detection was 10 ng/mL"));
});

// #182 AC1: disagreement is explicit, not a silent read as pass.
test("one dissenting signal makes the ensemble unsupported and says so", async () => {
  const verifier = ensemble(
    ["deterministic", new DeterministicClaimVerifier({ now: () => NOW })],
    ["model", new ModelClaimVerifier(new FakeModel('{"supported": false, "reason": "the span does not state the limit"}'), { now: () => NOW })],
  );
  const result = await verifier.verify(claim());
  assert.equal(result.supported, false);
  assert.equal(result.verifier, "verifier-ensemble-v1");
  assert.match(result.reason, /disagreement/);
  assert.match(result.reason, /model/);
  assert.equal(result.span_hash, spanHash("the limit of detection was 10 ng/mL"));
});

// A claim that was never verified must not be demoted, and no signal may run.
test("a non-verified claim returns before any signal is consulted", async () => {
  const verifier = ensemble(["deterministic", new Throwing()]);
  const result = await verifier.verify(claim({ status: "inferred" }));
  assert.equal(result.supported, true);
  assert.equal(result.span_hash, null);
  assert.match(result.reason, /no demotion/);
});

test("an ensemble without a signal refuses to construct", () => {
  assert.throws(
    () => new EnsembleClaimVerifier({ signals: [], now: () => NOW }),
    /at least one signal/,
  );
});

test("a throwing signal is an error, not silence, and fails closed", async () => {
  const verifier = ensemble(
    ["deterministic", new DeterministicClaimVerifier({ now: () => NOW })],
    ["model", new Throwing()],
  );
  const result = await verifier.verify(claim());
  assert.equal(result.supported, false);
  assert.equal(result.verifier, "verifier-ensemble-v1");
  assert.match(result.reason, /error/);
  assert.match(result.reason, /provider timeout/);
});
