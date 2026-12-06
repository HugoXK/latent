import test from "node:test";
import assert from "node:assert/strict";
import { Store } from "@latent/store";
import { createApplication } from "../src/application.js";
import {
  createConstraintState,
  setConstraintVariable,
} from "../src/constraints.js";
import type { QuestionDefinition } from "../src/constraints.js";
import { DEFAULT_MIN_SAMPLES } from "../src/priors.js";
import type { Idea, Outcome } from "../src/types.js";
import type { VerticalPack } from "../src/vertical.js";
import type { Reconstructor } from "../src/ports.js";

/**
 * #28: the prior parser exists in `priors.ts` but had no production caller, so
 * `latent ask` kept printing the declared igem priors no matter how many
 * outcomes the store held. These tests pin the wiring: the view carries the
 * outcome-backed prior, and an idea without an outcome is not evidence.
 */

const question: QuestionDefinition = {
  id: "q.lab.bsl",
  variable: "lab.bsl",
  prompt: "What biosafety level does the lab have?",
  blocking: true,
  options: [
    { value: 1, label: "BSL-1", prior: 0.98 },
    { value: 2, label: "BSL-2", prior: 0.01 },
    { value: 3, label: "BSL-3", prior: 0.005 },
    { value: 4, label: "BSL-4", prior: 0.005 },
  ],
};

const vertical: VerticalPack = {
  id: "test",
  name: "Test",
  variables: ["lab.bsl"],
  questions: [question],
  gates: [],
  briefTemplate: "brief",
};

const reconstructor: Reconstructor = {
  async reconstruct() {
    throw new Error("not used");
  },
};

const IDEA_CLOCK = "2026-12-04T00:00:00.000Z";

function idea(id: string): Idea {
  return {
    id,
    version: 1,
    title: id,
    one_liner: id,
    status: "developed",
    hypotheses: [
      {
        id: "hyp_aaaaaaaa",
        variant: "conservative",
        statement: "do the thing",
        confidence: 0.4,
        confidence_basis: "C",
      },
    ],
    assumptions: [],
    claims: [],
    schema_version: "1.0.0",
  };
}

/** Schema ids are `idea_`/`out_` plus at least eight lowercase alphanumerics. */
function ideaId(short: string): string {
  return `idea_${short.padEnd(8, "0")}`;
}

function outId(short: string): string {
  return `out_${short.padEnd(8, "0")}`;
}

function answered(ideaId: string, value: unknown) {
  const state = setConstraintVariable(
    createConstraintState("test", [question]),
    "lab.bsl",
    value,
    "user",
    1,
    IDEA_CLOCK,
  );
  return { ideaId, state };
}

function outcome(
  id: string,
  ideaId: string,
  decidedAt: string,
  success = true,
): Outcome {
  return {
    id,
    idea_id: ideaId,
    decision: "tested",
    decided_at: decidedAt,
    realised_success: success,
    schema_version: "1.0.0",
  };
}

function makeApp() {
  const store = new Store();
  const app = createApplication({
    store,
    reconstructor,
    vertical,
    clock: () => IDEA_CLOCK,
  });
  return { store, app };
}

test("five outcomes at the threshold turn the prior empirical", () => {
  const { store, app } = makeApp();
  const ids = ["a", "b", "c", "d", "e"].map(ideaId);
  ids.forEach((id, index) => {
    store.putIdea(idea(id), "local");
    const { state } = answered(id, 1);
    store.putConstraintState(id, state, "local");
    store.putOutcome(
      outcome(outId(String(index)), id, `2026-01-0${index + 1}T00:00:00Z`), "local",
    );
  });

  const view = app.nextQuestion(ideaId("a"));
  const prior = view.priors.find((p) => p.id === "q.lab.bsl");
  assert.ok(prior);
  assert.equal(prior.source, "empirical");
  assert.equal(prior.sample_count, DEFAULT_MIN_SAMPLES);
  assert.equal(prior.options.length, 4);
  const one = prior.options.find((o) => o.value === 1);
  assert.ok(one);
  assert.equal(one.prior, (5 + 1) / (5 + 4));
  assert.equal(one.samples, 5);
  for (const option of prior.options.filter((o) => o.value !== 1)) {
    assert.equal(option.prior, 1 / (5 + 4));
  }
  const total = prior.options.reduce((sum, option) => sum + option.prior, 0);
  assert.ok(Math.abs(total - 1) < 1e-12);
});

test("below the threshold the prior stays uniform and reports its sample count", () => {
  const { store, app } = makeApp();
  for (let index = 0; index < 4; index += 1) {
    const id = ideaId(String(index));
    store.putIdea(idea(id), "local");
    const { state } = answered(id, 1);
    store.putConstraintState(id, state, "local");
    store.putOutcome(
      outcome(outId(String(index)), id, `2026-01-0${index + 1}T00:00:00Z`), "local",
    );
  }

  const prior = app.nextQuestion(ideaId("0")).priors.find(
    (p) => p.id === "q.lab.bsl",
  );
  assert.ok(prior);
  assert.equal(prior.source, "uniform");
  assert.equal(prior.sample_count, 4);
  for (const option of prior.options) assert.equal(option.prior, 1 / 4);
  assert.equal(prior.options.find((o) => o.value === 1)?.samples, 4);
});

test("an idea without an outcome does not count as evidence", () => {
  const { store, app } = makeApp();
  for (let index = 0; index < 5; index += 1) {
    const id = ideaId(String(index));
    store.putIdea(idea(id), "local");
    const { state } = answered(id, 1);
    store.putConstraintState(id, state, "local");
    // Only the first four have a realised outcome; the fifth answered but its
    // outcome has not happened yet.
    if (index < 4) {
      store.putOutcome(
        outcome(outId(String(index)), id, `2026-01-0${index + 1}T00:00:00Z`), "local",
      );
    }
  }

  const prior = app.nextQuestion(ideaId("0")).priors.find(
    (p) => p.id === "q.lab.bsl",
  );
  assert.ok(prior);
  assert.equal(prior.sample_count, 4);
  assert.equal(prior.source, "uniform");
});

test("one idea contributes one observation; a correction replaces the direction", () => {
  const { store, app } = makeApp();
  for (let index = 0; index < 4; index += 1) {
    const id = ideaId(String(index));
    store.putIdea(idea(id), "local");
    const { state } = answered(id, 1);
    store.putConstraintState(id, state, "local");
    store.putOutcome(
      outcome(outId(String(index)), id, `2026-01-0${index + 1}T00:00:00Z`), "local",
    );
  }
  store.putIdea(idea(ideaId("x")), "local");
  const { state } = answered(ideaId("x"), 1);
  store.putConstraintState(ideaId("x"), state, "local");
  store.putOutcome(outcome(outId("x1"), ideaId("x"), "2026-02-01T00:00:00Z", true), "local");
  store.putOutcome(outcome(outId("x2"), ideaId("x"), "2026-02-02T00:00:00Z", true), "local");

  let prior = app.nextQuestion(ideaId("x")).priors.find((p) => p.id === "q.lab.bsl");
  assert.ok(prior);
  assert.equal(prior.sample_count, 5);
  assert.equal(prior.source, "empirical");

  store.putOutcome(outcome(outId("x3"), ideaId("x"), "2026-02-03T00:00:00Z", false), "local");
  prior = app.nextQuestion(ideaId("x")).priors.find((p) => p.id === "q.lab.bsl");
  assert.ok(prior);
  assert.equal(prior.sample_count, 5);
  assert.equal(prior.source, "empirical");
});

test("the view keeps its four shipped keys and adds one prior per question", () => {
  const { store, app } = makeApp();
  store.putIdea(idea(ideaId("a")), "local");
  const { state } = answered(ideaId("a"), 2);
  store.putConstraintState(ideaId("a"), state, "local");

  const view = app.nextQuestion(ideaId("a"));
  assert.equal(view.idea_id, ideaId("a"));
  assert.equal(typeof view.ready, "boolean");
  assert.ok(Array.isArray(view.blocking));
  assert.ok(view.question === null || typeof view.question === "object");
  assert.equal(view.priors.length, vertical.questions.length);
  assert.equal(view.priors[0]?.id, "q.lab.bsl");
  assert.equal(view.priors[0]?.sample_count, 0);
  assert.equal(view.priors[0]?.source, "uniform");
});
