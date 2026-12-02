import test from "node:test";
import assert from "node:assert/strict";
import { Store } from "../src/index.js";
import type { Idea } from "@latent/core";

/**
 * `Store.transaction` is the primitive that makes "state and event commit
 * together" possible: today `putIdea` and `appendEvent` each autocommit, so a
 * throw between them leaves a state row with no audit event (#159).
 */

const idea: Idea = {
  id: "idea_tx000001",
  version: 1,
  title: "an idea",
  one_liner: "o",
  status: "developed",
  hypotheses: [
    {
      id: "hyp_1",
      variant: "conservative",
      statement: "s",
      confidence: 0.4,
      confidence_basis: "C",
    },
  ],
  assumptions: [],
  claims: [],
  schema_version: "1.0.0",
};

test("a throw inside transaction() rolls every write back and rethrows the same error", () => {
  const store = new Store();
  try {
    const boom = new Error("injected mid-transaction failure");
    assert.throws(
      () =>
        store.transaction(() => {
          store.putIdea(idea);
          store.appendEvent("idea.developed", idea.id, {});
          throw boom;
        }),
      (error: unknown) => error === boom,
      "the caller's error instance is rethrown, not wrapped",
    );
    assert.equal(store.getIdea(idea.id), null, "the state write did not survive");
    assert.deepEqual(store.listEvents(idea.id), [], "the event write did not survive");
  } finally {
    store.close();
  }
});

test("a successful transaction() commits the state and the event together", () => {
  const store = new Store();
  try {
    const eventId = store.transaction(() => {
      store.putIdea(idea);
      return store.appendEvent("idea.developed", idea.id, {});
    });
    assert.deepEqual(store.getIdea(idea.id), idea);
    const events = store.listEvents(idea.id);
    assert.equal(events.length, 1);
    assert.equal(events[0]?.id, eventId);
    assert.equal(events[0]?.type, "idea.developed");
  } finally {
    store.close();
  }
});

test("a nested transaction() throws STORE_TX_NESTED and the outer transaction still commits", () => {
  const store = new Store();
  try {
    store.transaction(() => {
      store.putIdea(idea);
      assert.throws(
        () => store.transaction(() => undefined),
        (error: unknown) =>
          error instanceof Error &&
          (error as Error & { code?: string }).code === "STORE_TX_NESTED",
        "nesting is rejected with a stable code instead of a silent second BEGIN",
      );
      store.appendEvent("idea.developed", idea.id, {});
    });
    assert.deepEqual(store.getIdea(idea.id), idea, "the rejected inner transaction did not abort the outer one");
    assert.equal(store.listEvents(idea.id).length, 1);
  } finally {
    store.close();
  }
});
