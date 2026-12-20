import test from "node:test";
import assert from "node:assert/strict";
import {
  TransitionError,
  canTransition,
  transition,
} from "../src/index.js";
import type { Idea } from "../src/index.js";

function idea(overrides: Partial<Idea> = {}): Idea {
  return {
    id: "idea_test0001",
    version: 1,
    title: "t",
    one_liner: "o",
    status: "developed",
    hypotheses: [
      {
        id: "hyp_1",
        variant: "conservative",
        statement: "s",
        confidence: 0.5,
        confidence_basis: "C",
      },
    ],
    assumptions: [],
    claims: [],
    ...overrides,
  };
}

test("developed -> verifying is allowed when no high-risk assumption is open", () => {
  const next = transition(idea(), "verifying", "2026-11-25T00:00:00Z");
  assert.equal(next.status, "verifying");
  assert.equal(next.version, 2);
});

test("developed -> verifying is blocked by a high-risk unconfirmed assumption", () => {
  const blocked = idea({
    assumptions: [
      { id: "asm_1", statement: "s", status: "unconfirmed", risk: "high" },
    ],
  });
  assert.throws(
    () => transition(blocked, "verifying"),
    (e: unknown) => e instanceof TransitionError && e.code === "BLOCKING_ASSUMPTIONS",
  );
});

test("illegal transitions throw", () => {
  assert.equal(canTransition("killed", "developed"), false);
  assert.throws(
    () => transition(idea({ status: "killed" }), "developed"),
    (e: unknown) => e instanceof TransitionError && e.code === "ILLEGAL_TRANSITION",
  );
});

test("every state an idea can be parked from can be revived into", () => {
  // #201 R1 2: revive replays where the idea was parked from; every such walk back is legal.
  for (const status of ["developed", "incubating", "verifying", "viable"] as const) {
    assert.equal(canTransition(status, "parked"), true);
    assert.equal(canTransition("parked", status), true);
  }
});

test("viable -> briefed is allowed", () => {
  const next = transition(idea({ status: "viable" }), "briefed");
  assert.equal(next.status, "briefed");
});

test("transition refuses viable: promote() is the only entry (#158)", () => {
  // The edge stays in ALLOWED because `promote()` walks it; `transition()` is
  // what refuses, before the lookup, so the message names the rule.
  assert.equal(canTransition("verifying", "viable"), true);
  assert.throws(
    () => transition(idea({ status: "verifying" }), "viable"),
    (e: unknown) =>
      e instanceof TransitionError &&
      e.code === "PROMOTION_REQUIRED" &&
      /promote\(\)/.test(e.message),
  );
});
