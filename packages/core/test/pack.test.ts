import test from "node:test";
import assert from "node:assert/strict";
import {
  PackValidationError,
  assertValidPack,
  validateVerticalPack,
} from "../src/index.js";
import type { VerticalPack } from "../src/index.js";

const gate = {
  key: "readout",
  name: "Readout",
  criteria: "dose response",
  falsifier: "no response",
  fallback: "change_readout" as const,
  hard: true,
};

const base: VerticalPack = {
  id: "test",
  name: "Test pack",
  variables: ["lab.bsl", "lab.readers"],
  questions: [
    {
      id: "q.bsl",
      variable: "lab.bsl",
      prompt: "BSL?",
      options: [
        { value: 1, label: "1" },
        { value: 2, label: "2" },
      ],
    },
    {
      id: "q.readers",
      variable: "lab.readers",
      prompt: "Reader?",
      dependsOn: [{ variable: "lab.bsl", equals: 2 }],
      options: [{ value: "plate", label: "Plate" }],
    },
  ],
  gates: [gate],
  briefTemplate: "brief.md",
};

test("the base pack validates", () => {
  assert.deepEqual(validateVerticalPack(base), []);
  assert.doesNotThrow(() => assertValidPack(base));
});

test("duplicate variables are rejected", () => {
  const issues = validateVerticalPack({ ...base, variables: ["x", "x"] });
  assert.ok(issues.some((issue) => issue.code === "DUPLICATE_VARIABLE"));
});

test("a question variable must be declared", () => {
  const issues = validateVerticalPack({
    ...base,
    questions: [{ ...base.questions[0]!, variable: "missing" }],
  });
  assert.ok(issues.some((issue) => issue.code === "UNKNOWN_VARIABLE"));
});

test("a conditional dependency must name an existing option", () => {
  const issues = validateVerticalPack({
    ...base,
    questions: [
      base.questions[0]!,
      { ...base.questions[1]!, dependsOn: [{ variable: "lab.bsl", equals: 9 }] },
    ],
  });
  assert.ok(issues.some((issue) => issue.code === "DEPENDENCY_VALUE"));
});

test("gates must be unique and complete", () => {
  const issues = validateVerticalPack({
    ...base,
    gates: [gate, { ...gate, name: "" }],
  });
  assert.ok(issues.some((issue) => issue.code === "DUPLICATE_GATE"));
  assert.ok(issues.some((issue) => issue.code === "INCOMPLETE_GATE"));
});

test("assertValidPack throws PackValidationError", () => {
  assert.throws(
    () => assertValidPack({ ...base, gates: [] }),
    (error: unknown) => error instanceof PackValidationError,
  );
});

// #189 adds two question kinds: `boolean` and `number`. Neither has a list of
// options, so the old "not text => needs options" rule refused a pack that uses
// them. Bounds are validated where the kind can actually hold them.
const kinds: VerticalPack = {
  ...base,
  variables: ["team.wet", "budget.total"],
  questions: [
    {
      id: "q.wet",
      variable: "team.wet",
      prompt: "Wet lab?",
      kind: "boolean",
      options: [],
    },
    {
      id: "q.budget",
      variable: "budget.total",
      prompt: "Total budget?",
      kind: "number",
      min: 100,
      max: 5000,
      options: [],
    },
  ],
};

test("boolean and number questions need no options", () => {
  assert.deepEqual(validateVerticalPack(kinds), []);
});

test("a single question still needs options", () => {
  const issues = validateVerticalPack({
    ...base,
    questions: [{ ...base.questions[0]!, options: [] }],
  });
  assert.ok(issues.some((issue) => issue.code === "NO_OPTIONS"));
});

test("number bounds must be finite and ordered, and only on a number", () => {
  const numberQuestion = kinds.questions[1]!;
  const inverted = validateVerticalPack({
    ...kinds,
    questions: [kinds.questions[0]!, { ...numberQuestion, min: 5000, max: 100 }],
  });
  assert.ok(inverted.some((issue) => issue.code === "INVALID_RANGE"));

  const infinite = validateVerticalPack({
    ...kinds,
    questions: [kinds.questions[0]!, { ...numberQuestion, max: Number.POSITIVE_INFINITY }],
  });
  assert.ok(infinite.some((issue) => issue.code === "INVALID_RANGE"));

  const wrongKind = validateVerticalPack({
    ...kinds,
    questions: [{ ...kinds.questions[0]!, min: 1 }, kinds.questions[1]!],
  });
  assert.ok(wrongKind.some((issue) => issue.code === "BOUNDS_NOT_NUMBER"));
});

test("a null bound is a malformed pack, not an absent bound", () => {
  const numberQuestion = kinds.questions[1]!;
  // JSON has no `undefined`: a pack that writes `"max": null` must not load as
  // "no upper bound", and must not fall back to 0 either.
  const nullMax = validateVerticalPack({
    ...kinds,
    questions: [
      kinds.questions[0]!,
      { ...numberQuestion, max: null as unknown as number },
    ],
  });
  assert.ok(nullMax.some((issue) => issue.code === "INVALID_RANGE"));
  assert.ok(!nullMax.some((issue) => issue.code === "NO_OPTIONS"));

  const nullMin = validateVerticalPack({
    ...kinds,
    questions: [
      kinds.questions[0]!,
      { ...numberQuestion, min: null as unknown as number },
    ],
  });
  assert.ok(nullMin.some((issue) => issue.code === "INVALID_RANGE"));

  const absent = validateVerticalPack({
    ...kinds,
    questions: [
      kinds.questions[0]!,
      { ...numberQuestion, min: undefined, max: undefined },
    ],
  });
  assert.ok(!absent.some((issue) => issue.code === "INVALID_RANGE"));
});
