import test from "node:test";
import assert from "node:assert/strict";
import { Store } from "@latent/store";
import { createApplication, IdeaOutcomeError } from "../src/application.js";
import type { Idea, IdeaStatus } from "../src/types.js";
import type { PrincipalRef } from "../src/suggestions.js";
import type { Reconstructor } from "../src/ports.js";
import type { VerticalPack } from "../src/vertical.js";

/**
 * #203 AC1/AC2: parked and killed are already edges in the state machine, but
 * nothing could reach them. These tests pin the three verbs, the illegal edge
 * (killed is terminal) and the audit event each move writes.
 */

const NOW = "2026-12-05T03:10:00.000Z";
const HUMAN: PrincipalRef = { id: "user_owner", kind: "human" };

const vertical: VerticalPack = {
  id: "test",
  name: "Test",
  variables: [],
  questions: [],
  gates: [],
  briefTemplate: "brief",
};

const reconstructor: Reconstructor = {
  async reconstruct() {
    throw new Error("not used");
  },
};

function idea(status: IdeaStatus): Idea {
  return {
    id: "idea_outcome1",
    version: 1,
    title: "an idea",
    one_liner: "one line",
    status,
    hypotheses: [
      {
        id: "hyp_outcome1",
        variant: "conservative",
        statement: "do the thing",
        confidence: 0.4,
        confidence_basis: "C",
      },
    ],
    assumptions: [],
    claims: [],
    // `#158`: parking drops the record from the head and revive restores it from
    // the history, so a parked `viable` row must have been promotable first.
    ...(status === "viable" || status === "briefed"
      ? {
          promotion: {
            actor: { kind: "human" as const, id: "fixture" },
            at: NOW,
            gate_ids: ["gate_outcome_fixture"],
            mode: "gates" as const,
          },
        }
      : {}),
    schema_version: "1.0.0",
  };
}

function setup(status: IdeaStatus = "developed") {
  const store = new Store(":memory:");
  const row = idea(status);
  store.putIdea(row, "local");
  const app = createApplication({ store, reconstructor, vertical, clock: () => NOW });
  return { store, app, row };
}

test("park then revive returns to the previous state", () => {
  const { store, app } = setup("developed");
  app.parkIdea("idea_outcome1", { reason: "no budget this quarter", principal: HUMAN });
  assert.equal(store.getIdea("idea_outcome1", "local")?.status, "parked");
  app.reviveIdea("idea_outcome1", { principal: HUMAN });
  assert.equal(store.getIdea("idea_outcome1", "local")?.status, "developed");
  app.parkIdea("idea_outcome1", { reason: "again", principal: HUMAN });
  assert.equal(store.getIdea("idea_outcome1", "local")?.status, "parked");
});

test("a killed idea cannot be parked or revived", () => {
  const { store, app } = setup("verifying");
  app.killIdea("idea_outcome1", { reason: "the premise failed", principal: HUMAN });
  assert.equal(store.getIdea("idea_outcome1", "local")?.status, "killed");
  for (const move of [
    () => app.parkIdea("idea_outcome1", { reason: "x", principal: HUMAN }),
    () => app.reviveIdea("idea_outcome1", { principal: HUMAN }),
  ]) {
    assert.throws(move, (error: unknown) => {
      assert.ok(error instanceof IdeaOutcomeError);
      assert.equal(error.code, "IDEA_INVALID_TRANSITION");
      assert.equal(error.status, 409);
      return true;
    });
  }
  assert.equal(store.getIdea("idea_outcome1", "local")?.status, "killed");
});

test("parking a fragment is the same 409, not a 500", () => {
  const { app } = setup("fragment");
  assert.throws(
    () => app.parkIdea("idea_outcome1", { reason: "x", principal: HUMAN }),
    (error: unknown) =>
      error instanceof IdeaOutcomeError && error.code === "IDEA_INVALID_TRANSITION",
  );
});

test("each move writes one audit event with who, why and from/to", () => {
  const { store, app } = setup("developed");
  app.parkIdea("idea_outcome1", { reason: "no budget", principal: HUMAN });
  app.reviveIdea("idea_outcome1", { principal: HUMAN });
  app.killIdea("idea_outcome1", { reason: "premise failed", principal: HUMAN });

  const events = store.listEvents("local", "idea_outcome1");
  assert.deepEqual(
    events.map((event) => event.type),
    ["idea.parked", "idea.revived", "idea.killed"],
  );
  const [parked, revived, killed] = events.map(
    (event) => event.data as Record<string, unknown>,
  );
  assert.ok(parked && revived && killed, "the three moves each wrote an event");
  assert.equal(parked.reason, "no budget");
  assert.equal(parked.from, "developed");
  assert.equal(parked.to, "parked");
  assert.equal(parked.principal_id, HUMAN.id);
  assert.equal(parked.principal_kind, "human");
  assert.equal(parked.at, NOW);
  assert.equal(revived.from, "parked");
  assert.equal(revived.to, "developed");
  assert.equal(killed.reason, "premise failed");
  assert.equal(killed.to, "killed");
});

test("a missing idea is a 404, and an unknown principal kind is refused", () => {
  const { app } = setup("developed");
  assert.throws(
    () => app.parkIdea("idea_nope", { reason: "x", principal: HUMAN }),
    (error: unknown) => error instanceof Error && error.name === "ApplicationNotFoundError",
  );
  assert.throws(
    () =>
      app.parkIdea("idea_outcome1", {
        reason: "x",
        principal: { id: "m", kind: "model" } as never,
      }),
    (error: unknown) => error instanceof Error,
  );
});

test("revive returns to every status an idea can be parked from (#203 finding 2)", () => {
  for (const status of ["developed", "incubating", "verifying", "viable"] as const) {
    const { store, app } = setup(status);
    app.parkIdea("idea_outcome1", { reason: `pause ${status}`, principal: HUMAN });
    assert.equal(store.getIdea("idea_outcome1", "local")?.status, "parked");
    app.reviveIdea("idea_outcome1", { principal: HUMAN });
    assert.equal(
      store.getIdea("idea_outcome1", "local")?.status,
      status,
      `parked from ${status} revives back to it`,
    );
    store.close();
  }
});

test("revive restores the promotion record from the history (#158 AC5)", () => {
  const { store, app } = setup("viable");
  const before = store.getIdea("idea_outcome1", "local");
  assert.ok(before?.promotion, "the fixture starts promoted");
  app.parkIdea("idea_outcome1", { reason: "revisit next quarter", principal: HUMAN });
  const parked = store.getIdea("idea_outcome1", "local");
  assert.equal(parked?.status, "parked");
  assert.equal(parked?.promotion, undefined, "a parked row carries no promotion");
  app.reviveIdea("idea_outcome1", { principal: HUMAN });
  const revived = store.getIdea("idea_outcome1", "local");
  assert.equal(revived?.status, "viable");
  assert.deepEqual(revived?.promotion, before?.promotion, "the same record comes back");
});

test("revive refuses a promoted status whose history has no record (#158 AC5)", () => {
  const store = new Store(":memory:");
  // A row parked before #158 carries no promotion in its history; inventing one
  // would be a second promotion path, so the revive is refused by name. The row
  // is seeded as `parked` because the schema now refuses a new bare `viable`.
  store.appendEvent("idea.parked", "idea_outcome1", "local", { from: "viable" }, NOW);
  store.putIdea(idea("parked"), "local");
  const app = createApplication({ store, reconstructor, vertical, clock: () => NOW });
  assert.throws(
    () => app.reviveIdea("idea_outcome1", { principal: HUMAN }),
    (error: unknown) =>
      error instanceof IdeaOutcomeError && error.code === "IDEA_INVALID_TRANSITION",
  );
  store.close();
});

test("parking schedules 30 and 90 day follow-ups (#203 finding 5)", () => {
  const { store, app } = setup("developed");
  app.parkIdea("idea_outcome1", { reason: "no budget this quarter", principal: HUMAN });
  const at = (days: number): Date =>
    new Date(new Date(NOW).getTime() + days * 24 * 60 * 60 * 1000);
  assert.equal(store.dueFollowUps(at(29)).length, 0, "nothing is due before day 30");
  const day30 = store.dueFollowUps(at(30));
  assert.equal(day30.length, 1);
  assert.match(day30[0]?.note ?? "", /30/);
  assert.equal(day30[0]?.idea_id, "idea_outcome1");
  const day90 = store.dueFollowUps(at(90));
  assert.equal(day90.length, 2);
  assert.match(day90[1]?.note ?? "", /90/);
});
