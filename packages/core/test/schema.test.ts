import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import {
  SchemaValidationError,
  assertValid,
  isValid,
} from "../src/index.js";

function fixture(path: string): unknown {
  return JSON.parse(
    readFileSync(
      fileURLToPath(new URL(`../../../data/fixtures/${path}`, import.meta.url)),
      "utf8",
    ),
  ) as unknown;
}

test("a valid fragment passes runtime schema validation", () => {
  const fragment = {
    id: "frg_test0001",
    captured_at: "2026-11-25T00:00:00Z",
    kind: "text",
    content: "a fragment",
    privacy: "private",
  };
  assert.equal(isValid("fragment", fragment), true);
  assert.doesNotThrow(() => assertValid("fragment", fragment));
});

test("an invalid fragment throws with the schema name and errors", () => {
  assert.throws(
    () => assertValid("fragment", { id: "nope" }),
    (error: unknown) =>
      error instanceof SchemaValidationError &&
      error.schema === "fragment" &&
      error.errors.length > 0,
  );
});

test("a constraint state passes validation", () => {
  assert.doesNotThrow(() =>
    assertValid("constraint", {
      version: 1,
      vertical: "igem",
      variables: {},
      unknowns: [],
      blocking_unknowns: [],
      schema_version: "1.0.0",
    }),
  );
});

test("date-time and numeric bounds are enforced", () => {
  assert.throws(
    () =>
      assertValid("fragment", {
        id: "frg_fixture0001",
        captured_at: "not-a-date",
        kind: "text",
        content: "x",
        privacy: "private",
      }),
    SchemaValidationError,
  );
  assert.throws(
    () =>
      assertValid("claim", {
        id: "clm_fixture0001",
        text: "x",
        status: "unknown",
        confidence: 1.5,
        confidence_basis: "C",
        sources: [],
      }),
    SchemaValidationError,
  );
});

test("an idea with no hypotheses is rejected", () => {
  assert.throws(
    () =>
      assertValid("idea", {
        id: "idea_test0001",
        version: 1,
        title: "t",
        one_liner: "o",
        status: "developed",
        hypotheses: [],
        assumptions: [],
        claims: [],
      }),
    (error: unknown) =>
      error instanceof SchemaValidationError && error.schema === "idea",
  );
});

test("a question dependency accepts a scalar equals and rejects an array", () => {
  const idea = {
    id: "idea_fixture0001",
    version: 1,
    title: "A conditional question",
    one_liner: "One liner.",
    status: "developed",
    hypotheses: [
      {
        id: "hyp_1",
        variant: "conservative",
        statement: "A conservative reading.",
        confidence: 0.4,
        confidence_basis: "C",
      },
    ],
    assumptions: [],
    claims: [],
    open_questions: [
      {
        id: "q_flow",
        question: "Which readout?",
        expected_information_gain: 0.4,
        dependsOn: [{ variable: "lab.readers", equals: "flow" }],
      },
    ],
  };
  assert.doesNotThrow(() => assertValid("idea", idea));
  assert.throws(
    () =>
      assertValid("idea", {
        ...idea,
        open_questions: [
          {
            ...idea.open_questions[0],
            dependsOn: [{ variable: "lab.readers", equals: ["flow", "plate"] }],
          },
        ],
      }),
    SchemaValidationError,
    "equals is a scalar because the runtime compares with Object.is",
  );
});

test("a skipped-question trace carries the unmet dependency and its answer state", () => {
  const state = {
    version: 1,
    vertical: "igem",
    variables: {},
    unknowns: ["lab.bsl"],
    blocking_unknowns: [],
    skipped_questions: [
      {
        question_id: "q_flow",
        variable: "lab.flow_model",
        unmet: [
          { variable: "lab.bsl", expected: 2, actual: null, answered: false },
        ],
      },
    ],
    schema_version: "1.0.0",
  };
  assert.doesNotThrow(() => assertValid("constraint", state));
  assert.throws(
    () =>
      assertValid("constraint", {
        ...state,
        skipped_questions: [
          {
            question_id: "q_flow",
            variable: "lab.flow_model",
            unmet: [{ variable: "lab.bsl", expected: 2 }],
          },
        ],
      }),
    SchemaValidationError,
    "a skip reason without answered would hide the unanswered case",
  );
});

test("a non-scalar unmet dependency expected is rejected", () => {
  const base = {
    version: 1,
    vertical: "igem",
    variables: {},
    unknowns: [],
    blocking_unknowns: [],
    schema_version: "1.0.0",
  };
  const withExpected = (expected: unknown) => ({
    ...base,
    skipped_questions: [
      {
        question_id: "q.lab.readers",
        variable: "lab.readers",
        unmet: [{ variable: "lab.bsl", expected, answered: true, actual: 2 }],
      },
    ],
  });

  for (const [label, value] of [
    ["array", []],
    ["object", { value: 2 }],
  ] as const) {
    assert.throws(
      () => assertValid("constraint", withExpected(value)),
      (error: unknown) =>
        error instanceof SchemaValidationError &&
        error.errors.some(
          (issue) =>
            issue.instancePath ===
            "/skipped_questions/0/unmet/0/expected",
        ),
      `unmet_dependency.expected must reject the ${label} ${JSON.stringify(value)}`,
    );
  }

  for (const value of ["flow", 2, true, null]) {
    assert.doesNotThrow(
      () => assertValid("constraint", withExpected(value)),
      `expected ${JSON.stringify(value)} is a scalar and must be accepted`,
    );
  }
});

// The gate rule is prose in `hard.description` until the schema enforces it:
// `status: "pass"` on a hard gate is a human decision, and absent `hard` means
// hard (`default: true`). A soft gate may be model-decided; that is the bound.
test("hard gate: a pass decided by a model is refused by the schema", () => {
  for (const path of [
    "gate/invalid-hard-gate-pass-model.json",
    "gate/invalid-hard-gate-absent-model.json",
  ]) {
    assert.throws(
      () => assertValid("gate", fixture(path)),
      (error: unknown) =>
        error instanceof SchemaValidationError &&
        error.schema === "gate" &&
        error.errors.some(
          (issue) => issue.keyword === "if" && issue.schemaPath === "#/allOf/0/if",
        ),
      `${path} must be refused by the gate rule`,
    );
  }

  for (const path of [
    "gate/valid-hard-gate-human.json",
    "gate/valid-soft-gate-model.json",
  ]) {
    assert.doesNotThrow(
      () => assertValid("gate", fixture(path)),
      `${path} must still validate`,
    );
  }

  // The rule is about pass and waived, not about an undecided gate: an unknown
  // hard gate may still be decided by a rule.
  const unknown = {
    ...(fixture("gate/valid-hard-gate-human.json") as Record<string, unknown>),
    status: "unknown",
    decided_by: "rule",
  };
  assert.doesNotThrow(() => assertValid("gate", unknown));

  const waivedByModel = {
    ...(fixture("gate/valid-hard-gate-human.json") as Record<string, unknown>),
    status: "waived",
    decided_by: "model",
  };
  assert.throws(
    () => assertValid("gate", waivedByModel),
    SchemaValidationError,
    "a waived hard gate is also a human decision",
  );
});

// "Verified" means a source span supports it (AGENTS rule 2). A URL is not
// evidence, and a blank span is not a span.
test("verified span: a verified claim needs a non-blank source span", () => {
  for (const path of [
    "claim/invalid-verified-null-span.json",
    "claim/invalid-verified-blank-span.json",
  ]) {
    assert.throws(
      () => assertValid("claim", fixture(path)),
      (error: unknown) =>
        error instanceof SchemaValidationError &&
        error.schema === "claim" &&
        error.errors.some(
          (issue) => issue.keyword === "if" && issue.schemaPath === "#/allOf/0/if",
        ),
      `${path} must be refused by the verified-span rule`,
    );
  }

  for (const path of [
    "claim/valid-verified-with-span.json",
    "claim/valid-inferred-null-span.json",
  ]) {
    assert.doesNotThrow(
      () => assertValid("claim", fixture(path)),
      `${path} must still validate: only verified claims owe a span`,
    );
  }
});
