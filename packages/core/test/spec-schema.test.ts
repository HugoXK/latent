import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { compileSpec } from "../src/spec.js";
import { assertValid, isValid } from "../src/schema.js";
import type { Claim, Gate, Idea } from "../src/types.js";

/**
 * #191 AC4: the spec a compiler emits validates against its own schema.
 *
 * The red half: `spec.schema.json` does not exist, so `isValid("spec", …)` throws
 * `schema not found: https://latent.dev/schemas/spec.schema.json` and this module
 * fails at import time.
 */

function idea(): Idea {
  return {
    id: "idea_spec0001",
    version: 2,
    title: "spec idea",
    one_liner: "A spec one-liner.",
    status: "viable",
    hypotheses: [
      {
        id: "hyp_1",
        variant: "conservative",
        statement: "s",
        confidence: 0.4,
        confidence_basis: "C",
      },
    ],
    assumptions: [
      { id: "asm_1", statement: "readout", status: "confirmed", risk: "high" },
    ],
    claims: ["clm_1"],
    open_questions: [
      {
        id: "q_1",
        question: "What is the number?",
        expected_information_gain: 0.7,
        answered: false,
      },
    ],
  };
}

function claim(): Claim {
  return {
    id: "clm_1",
    text: "host is unknown",
    status: "unknown",
    confidence: 0.2,
    confidence_basis: "C",
    sources: [],
  };
}

function gate(): Gate {
  return {
    id: "gate_1",
    name: "readout",
    status: "pass",
    criteria: "dose response",
    falsifier: "no response",
    fallback: "change_readout",
    hard: true,
    decided_by: "human",
  };
}

test("a compiled spec validates against spec.schema.json", () => {
  const spec = compileSpec({
    idea: idea(),
    claims: [claim()],
    gates: [gate()],
    interfaces: [
      { name: "detect", contract: "sample -> result", inputs: ["sample"], outputs: ["result"] },
    ],
    data_contracts: [{ name: "sample", schema: "Sample v1" }],
    milestones: [{ name: "pilot", weeks: 3, exit_criteria: "signal" }],
    now: "2026-12-05T00:00:00Z",
  });
  assertValid("spec", spec);
  assert.equal(spec.created_at, "2026-12-05T00:00:00Z");
});

test("the fixture validates and a missing required field is refused", () => {
  const fixture = JSON.parse(
    readFileSync(
      fileURLToPath(new URL("../../../data/fixtures/spec/valid.json", import.meta.url)),
      "utf8",
    ),
  ) as { tests: unknown[]; id: string };
  assert.equal(isValid("spec", fixture), true);
  const noTests = { ...fixture, tests: [] };
  assert.equal(isValid("spec", noTests), false, "a spec with no test is not a spec");
});

test("an idea with no gate compiles to a valid spec", () => {
  const spec = compileSpec({
    idea: idea(),
    claims: [claim()],
    gates: [],
    now: "2026-12-05T00:00:00Z",
  });
  assert.equal(spec.tests.length, 1, "the schema requires a test, even with no gate");
  assert.match(spec.tests[0]!.name, /gate/);
  assertValid("spec", spec);
});
