import test from "node:test";
import assert from "node:assert/strict";
import {
  GateError,
  blockingGates,
  decideGate,
  gatesPromote,
} from "../src/index.js";
import type { Gate, Principal } from "../src/index.js";

const MODEL: Principal = { id: "model_1", kind: "agent", ownerId: "local" };
const HUMAN: Principal = { id: "human_1", kind: "human", ownerId: "local" };
const APPROVAL = "evt_approval0001";

function gate(overrides: Partial<Gate> = {}): Gate {
  return {
    id: "gate_test0001",
    name: "measurable readout",
    status: "unknown",
    criteria: "dose response",
    falsifier: "no response above 2x background",
    fallback: "change_readout",
    hard: true,
    decided_by: "rule",
    ...overrides,
  };
}

function decision(principal: Principal, approvalId: string | null = null) {
  return { principal, approval_id: approvalId };
}

test("a model cannot pass a hard gate", () => {
  assert.throws(
    () => decideGate(gate(), "pass", decision(MODEL)),
    (e: unknown) => e instanceof GateError && e.code === "HUMAN_REQUIRED",
  );
});

test("a human can pass a hard gate", () => {
  const next = decideGate(gate(), "pass", decision(HUMAN), "pilot data");
  assert.equal(next.status, "pass");
  assert.equal(next.decided_by, "human");
});

test("a waiver needs a human, a reason and an approval record", () => {
  assert.throws(
    () => decideGate(gate({ hard: false }), "waived", decision(MODEL), "x"),
    (e: unknown) => e instanceof GateError && e.code === "HUMAN_REQUIRED",
  );
  assert.throws(
    () => decideGate(gate({ hard: false }), "waived", decision(HUMAN), null),
    (e: unknown) => e instanceof GateError && e.code === "APPROVAL_REQUIRED",
  );
  assert.throws(
    () =>
      decideGate(gate({ hard: false }), "waived", decision(HUMAN, APPROVAL), null),
    (e: unknown) => e instanceof GateError && e.code === "APPROVAL_REQUIRED",
  );
  const next = decideGate(
    gate({ hard: false }),
    "waived",
    decision(HUMAN, APPROVAL),
    "accepted risk",
  );
  assert.equal(next.status, "waived");
});

test("unknown and fail block; pass and waived do not", () => {
  assert.equal(blockingGates([gate({ status: "unknown" })]).length, 1);
  assert.equal(blockingGates([gate({ status: "fail" })]).length, 1);
  assert.equal(blockingGates([gate({ status: "pass" })]).length, 0);
  assert.equal(blockingGates([gate({ status: "waived" })]).length, 0);
  assert.equal(gatesPromote([gate({ status: "pass" })]), true);
});
