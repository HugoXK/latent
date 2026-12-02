import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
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

// --- outbox and migration (#159 AC5–AC7) ------------------------------------

const ideaId = "idea_tx000002";

function secondIdea(): Idea {
  return { ...idea, id: ideaId };
}

test("a drained outbox row is not handed out twice", () => {
  const store = new Store();
  try {
    const eventId = store.appendEvent("idea.developed", idea.id, { n: 1 });
    store.enqueueOutbox(eventId, "idea.developed", idea.id, { n: 1 });
    const first = store.drainOutbox();
    assert.equal(first.length, 1);
    assert.equal(first[0]?.event_id, eventId);
    assert.equal(first[0]?.type, "idea.developed");
    assert.deepEqual(first[0]?.payload, { n: 1 });
    assert.deepEqual(store.drainOutbox(), [], "the second drain returns the same row otherwise");
  } finally {
    store.close();
  }
});

test("state and outbox row are one transaction: a rollback leaves the outbox empty", () => {
  const store = new Store();
  try {
    assert.throws(() =>
      store.transaction(() => {
        store.putIdea(secondIdea());
        const eventId = store.appendEvent("idea.developed", ideaId);
        store.enqueueOutbox(eventId, "idea.developed", ideaId, {});
        throw new Error("injected");
      }),
    );
    assert.equal(store.getIdea(ideaId), null);
    assert.deepEqual(store.drainOutbox(), [], "no delivery row survives a rolled-back state write");
  } finally {
    store.close();
  }
});

test("a v4 database migrates to v5 with its rows intact and an empty outbox", () => {
  const dir = mkdtempSync(join(tmpdir(), "latent-159-"));
  const path = join(dir, "v4.sqlite");
  try {
    const store = new Store(path);
    store.putIdea(idea);
    store.appendEvent("idea.developed", idea.id, {});
    store.close();

    // Simulate a database written by the previous release: user_version 4 and
    // no outbox table. This is the migration fixture the card asks for.
    const raw = new DatabaseSync(path);
    raw.exec("DROP TABLE outbox");
    raw.exec("PRAGMA user_version = 4");
    raw.close();

    const migrated = new Store(path);
    try {
      assert.equal(migrated.schemaVersion(), 5);
      assert.equal(migrated.getIdea(idea.id)?.id, idea.id, "the old idea row survived");
      assert.equal(migrated.listEvents(idea.id).length, 1, "the old event row survived");
      assert.deepEqual(migrated.drainOutbox(), [], "history is not backfilled into the outbox");
    } finally {
      migrated.close();
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a new database reports schema version 5", () => {
  const store = new Store();
  try {
    assert.equal(store.schemaVersion(), 5);
  } finally {
    store.close();
  }
});
