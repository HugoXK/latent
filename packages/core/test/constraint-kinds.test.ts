import test from "node:test";
import assert from "node:assert/strict";
import { Store } from "@latent/store";
import { createApplication } from "../src/application.js";
import {
  ConstraintAnswerError,
  answerConstraint,
  createConstraintState,
  questionInformationGain,
} from "../src/constraints.js";
import type { QuestionDefinition } from "../src/constraints.js";
import type { VerticalPack } from "../src/vertical.js";
import type { Reconstructor } from "../src/ports.js";

/**
 * #189: an interview needs question kinds beyond the option list. `boolean`
 * and `number` are new kinds; the parser must land on the typed value the
 * constraint state expects, and it must refuse rather than coerce anything it
 * cannot read. `validateAnswer` is the last line: even a caller that skips the
 * REPL parser (`apps/cli/src/interview.ts`) cannot store `"maybe"` as a boolean.
 */

const bool: QuestionDefinition = {
  id: "q.team.wet",
  variable: "team.wet",
  prompt: "Does the team have a wet lab?",
  kind: "boolean",
  blocking: true,
  options: [],
};

const number: QuestionDefinition = {
  id: "q.budget.total",
  variable: "budget.total",
  prompt: "What is the total budget?",
  kind: "number",
  min: 100,
  max: 50000,
  options: [],
};

const questions = [bool, number];

const vertical: VerticalPack = {
  id: "test",
  name: "Test",
  variables: questions.map((q) => q.variable),
  questions,
  gates: [],
  briefTemplate: "brief",
};

const reconstructor: Reconstructor = {
  async reconstruct() {
    throw new Error("not used");
  },
};

const CLOCK = "2026-12-04T00:00:00.000Z";
const IDEA_ID = "idea_interview0";

function makeApp() {
  const store = new Store();
  const app = createApplication({
    store,
    reconstructor,
    vertical,
    clock: () => CLOCK,
  });
  store.putIdea({
    id: IDEA_ID,
    version: 1,
    title: "interview fixture",
    one_liner: "interview fixture",
    status: "developed",
    hypotheses: [
      {
        id: "hyp_interview0",
        variant: "conservative",
        statement: "the team can run the assay",
        confidence: 0.4,
        confidence_basis: "C",
      },
    ],
    assumptions: [],
    claims: [],
    schema_version: "1.0.0",
  }, "local");
  return { store, app };
}

test("boolean: a yes/no answer is stored as a boolean, whatever it was typed as", () => {
  const { store, app } = makeApp();
  for (const value of [true, 1, "yes", "Y", " true "]) {
    const view = app.answerConstraint(IDEA_ID, "team.wet", value);
    assert.equal(view.value, true, JSON.stringify(value));
    assert.equal(store.getConstraintState(IDEA_ID, "local")?.variables["team.wet"]?.value, true);
  }
  for (const value of [false, 0, "no", "N", "false"]) {
    const view = app.answerConstraint(IDEA_ID, "team.wet", value);
    assert.equal(view.value, false, JSON.stringify(value));
  }
});

test("boolean: anything else is refused with the variable named, not coerced", () => {
  const { store, app } = makeApp();
  for (const value of ["maybe", 2, "", null, undefined, []]) {
    assert.throws(
      () => app.answerConstraint(IDEA_ID, "team.wet", value),
      (error: unknown) =>
        error instanceof ConstraintAnswerError &&
        error.code === "INVALID_CONSTRAINT_ANSWER" &&
        error.variable === "team.wet" &&
        error.message.includes("team.wet"),
      JSON.stringify(value),
    );
  }
  // A refused answer writes nothing: the state and the event log stay empty.
  assert.equal(store.getConstraintState(IDEA_ID, "local")?.variables["team.wet"], undefined);
  assert.equal(
    store.listEvents("local", IDEA_ID).filter((event) => event.type === "constraint.answered").length,
    0,
  );
});

test("number: numeric strings become numbers and the bounds are inclusive", () => {
  const { app } = makeApp();
  assert.equal(app.answerConstraint(IDEA_ID, "budget.total", 1500).value, 1500);
  assert.equal(app.answerConstraint(IDEA_ID, "budget.total", "2500").value, 2500);
  assert.equal(app.answerConstraint(IDEA_ID, "budget.total", 100).value, 100);
  assert.equal(app.answerConstraint(IDEA_ID, "budget.total", "50000").value, 50000);
});

test("number: out of range, non-finite and empty input are refused", () => {
  const { store, app } = makeApp();
  // 99 and 50001 are one step outside each bound; the boundary itself passes
  // in the previous test, so this pins the comparison operator, not the bound.
  for (const value of [99, 50001, "abc", "", " ", Number.NaN, Infinity, null]) {
    assert.throws(
      () => app.answerConstraint(IDEA_ID, "budget.total", value),
      (error: unknown) =>
        error instanceof ConstraintAnswerError &&
        error.code === "INVALID_CONSTRAINT_ANSWER" &&
        error.variable === "budget.total",
      JSON.stringify(value),
    );
  }
  assert.equal(
    store.listEvents("local", IDEA_ID).filter((event) => event.type === "constraint.answered").length,
    0,
  );
});

test("number: a radix or exponent string is refused, not reinterpreted", () => {
  const { store, app } = makeApp();
  // `Number()` reads `0x`/`0b`/`0o` prefixes and exponents. A person answering
  // "what is the total budget?" did not mean 256 when they typed `0x100`, and
  // rewriting it into a plausible decimal is the silent reinterpretation #352
  // and #363 already refused elsewhere.
  for (const value of ["0x100", "0b111110100", "0o1000", "1e3", " 0x100 ", "+1e3"]) {
    assert.throws(
      () => app.answerConstraint(IDEA_ID, "budget.total", value),
      (error: unknown) =>
        error instanceof ConstraintAnswerError &&
        error.code === "INVALID_CONSTRAINT_ANSWER" &&
        error.variable === "budget.total",
      JSON.stringify(value),
    );
  }
  // A refused answer writes nothing, so none of the six reached the state.
  assert.equal(store.getConstraintState(IDEA_ID, "local")?.variables["budget.total"], undefined);
  assert.equal(
    store.listEvents("local", IDEA_ID).filter((event) => event.type === "constraint.answered").length,
    0,
  );
  // Decimal literals, including a padded and a signed one, still answer.
  assert.equal(app.answerConstraint(IDEA_ID, "budget.total", " 2500 ").value, 2500);
  assert.equal(app.answerConstraint(IDEA_ID, "budget.total", "+2500").value, 2500);
  assert.equal(app.answerConstraint(IDEA_ID, "budget.total", "2500.5").value, 2500.5);
});

test("validateAnswer is the last line even without the REPL parser", () => {
  // `answerConstraint` on a raw state is what a non-CLI caller reaches; the
  // string "yes" is not a boolean there, so the state cannot be poisoned.
  const state = createConstraintState("test", questions);
  assert.throws(
    () => answerConstraint(state, [bool], "team.wet", "yes"),
    (error: unknown) =>
      error instanceof ConstraintAnswerError && error.variable === "team.wet",
  );
  assert.throws(
    () => answerConstraint(state, [number], "budget.total", 100000),
    (error: unknown) =>
      error instanceof ConstraintAnswerError && error.variable === "budget.total",
  );
  const answered = answerConstraint(state, [bool], "team.wet", true);
  assert.equal(answered.variables["team.wet"]?.value, true);
});

test("both new kinds stay askable until answered, then stop scoring", () => {
  const state = createConstraintState("test", questions);
  const boolGain = questionInformationGain(bool, state);
  const numberGain = questionInformationGain(number, state);
  assert.ok(boolGain > 0);
  assert.ok(numberGain > 0);
  // No option distribution exists for either kind, so the declared `blocking`
  // multiplier does not apply: the confidence is the whole signal.
  assert.equal(boolGain, 1);
  assert.equal(numberGain, 1);

  const answered = answerConstraint(state, [bool], "team.wet", true);
  assert.equal(questionInformationGain(bool, answered), 0);
  assert.ok(questionInformationGain(number, answered) > 0);
});
