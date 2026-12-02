import test from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { Store } from "../src/index.js";
import type { Idea } from "@latent/core";

/**
 * `Store.transaction` is the primitive that makes "state and event commit
 * together" possible: `putIdea` and `appendEvent` each autocommit on their own,
 * so a throw between them leaves a state row with no audit event (#159).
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
      );
      store.appendEvent("idea.developed", idea.id, {});
    });
    assert.deepEqual(store.getIdea(idea.id), idea);
    assert.equal(store.listEvents(idea.id).length, 1);
  } finally {
    store.close();
  }
});

test("an async callback is refused before it runs and nothing is written", async () => {
  const store = new Store();
  try {
    let reachedAfterAwait = false;
    assert.throws(
      () =>
        // @ts-expect-error - the Sync<T> pin refuses an async callback at compile time
        store.transaction(async () => {
          await new Promise((resolve) => setTimeout(resolve, 20));
          reachedAfterAwait = true;
          store.putIdea(idea);
          store.appendEvent("idea.developed", idea.id, {});
        }),
      (error: unknown) =>
        error instanceof Error &&
        (error as Error & { code?: string }).code === "STORE_TX_ASYNC",
      "an async callback is refused instead of committing an empty transaction",
    );
    await new Promise((resolve) => setTimeout(resolve, 120));
    assert.equal(reachedAfterAwait, false, "the refused callback never resumed");
    assert.equal(store.getIdea(idea.id), null, "the async body's write never happened");
    assert.equal(store.listEvents(idea.id).length, 0, "no event was autocommitted");
    assert.equal(store.schemaVersion(), 5, "the connection is still usable");
  } finally {
    store.close();
  }
});

test("a custom thenable and a generator callback are refused too", () => {
  const store = new Store();
  try {
    const thenable = {
      then(resolve: () => void) {
        setTimeout(() => {
          store.putIdea(idea);
          resolve();
        }, 0);
      },
    };
    assert.throws(
      () => store.transaction(() => thenable),
      (error: unknown) =>
        error instanceof Error &&
        (error as Error & { code?: string }).code === "STORE_TX_ASYNC",
      "a duck-typed thenable is refused, not only a native Promise",
    );
    assert.throws(
      () => store.transaction(function* (): Generator<never, void, never> {}),
      (error: unknown) =>
        error instanceof Error &&
        (error as Error & { code?: string }).code === "STORE_TX_ASYNC",
      "a generator body has not run when the callback returns, so it is refused",
    );
    assert.equal(store.schemaVersion(), 5, "the connection is still usable");
  } finally {
    store.close();
  }
});

test("a sync callback that returns a promise is refused, and work it already scheduled is not ours", async () => {
  const store = new Store();
  try {
    assert.throws(
      () =>
        store.transaction(() =>
          // @ts-expect-error - the Sync<T> pin refuses a returned promise at compile time
          Promise.resolve().then(() => {
            store.putIdea(idea);
          }),
        ),
      (error: unknown) =>
        error instanceof Error &&
        (error as Error & { code?: string }).code === "STORE_TX_ASYNC",
      "a returned thenable is refused rather than committed as an empty transaction",
    );
    // A microtask the callback scheduled itself still runs: no guard can unschedule
    // it, so the contract is "refused", not "cancelled". The await case above is the
    // one that must leave nothing behind, and the type pin stops it at compile time.
    await new Promise((resolve) => setTimeout(resolve, 60));
    assert.equal(store.schemaVersion(), 5, "the connection is still usable after the refusal");
  } finally {
    store.close();
  }
});

const ideaId = "idea_tx000002";

function secondIdea(): Idea {
  return { ...idea, id: ideaId };
}

test("a drained row is re-delivered until it is acked, then never again", () => {
  const store = new Store();
  try {
    const eventId = store.appendEvent("idea.developed", idea.id, { n: 1 });
    store.enqueueOutbox(eventId, "idea.developed", idea.id, { n: 1 });
    const first = store.drainOutbox();
    assert.equal(first.length, 1);
    assert.equal(first[0]?.event_id, eventId);
    assert.deepEqual(first[0]?.payload, { n: 1 });
    assert.equal(
      store.drainOutbox().length,
      1,
      "an unacked row is handed out again rather than silently dropped",
    );
    assert.equal(store.ackOutbox([eventId]), 1);
    assert.deepEqual(store.drainOutbox(), [], "an acked row is never handed out again");
    assert.equal(store.ackOutbox([eventId]), 0, "a repeated ack is a no-op, not an error");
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

const HOLD_SCRIPT = `
import { DatabaseSync } from "node:sqlite";
const [path, holdMs, ideaId] = process.argv.slice(1);
const db = new DatabaseSync(path);
db.exec("PRAGMA busy_timeout = 5000;");
db.exec("BEGIN IMMEDIATE");
db.prepare("INSERT INTO ideas (id, status, version, data) VALUES (?, ?, ?, ?)")
  .run(ideaId, "developed", 7, JSON.stringify({ id: ideaId, version: 7 }));
db.prepare("INSERT INTO events (id, at, type, subject, data) VALUES (?, ?, ?, ?, ?)")
  .run("evt_holder", new Date(0).toISOString(), "idea.revised", ideaId, "{}");
await new Promise((resolve) => setTimeout(resolve, Number(holdMs)));
db.exec("COMMIT");
db.close();
`;

function holdWriteTransaction(path: string, holdMs: number, ideaId: string) {
  return spawn(
    process.execPath,
    ["--input-type=module", "-e", HOLD_SCRIPT, path, String(holdMs), ideaId],
    { stdio: "ignore" },
  );
}

test("a second connection's write transaction does not lose the first one's event", async () => {
  const dir = mkdtempSync(join(tmpdir(), "latent-159-conc-"));
  const path = join(dir, "concurrent.sqlite");
  const subject = "idea_txconcurrent";
  const store = new Store(path);
  try {
    const child = holdWriteTransaction(path, 250, subject);
    await new Promise((resolve) => setTimeout(resolve, 100));
    store.transaction(() => {
      store.putIdea({ ...idea, id: subject, version: 9 });
      store.appendEvent("idea.revised", subject);
    });
    const exitCode = await new Promise<number | null>((resolve) =>
      child.on("exit", (code) => resolve(code)),
    );
    assert.equal(exitCode, 0, "neither writer hit SQLITE_BUSY");
    assert.equal(store.listEvents(subject).length, 2, "both events survived");
    assert.equal(store.getIdea(subject)?.version, 9, "the later commit wins the row");
  } finally {
    store.close();
    rmSync(dir, { recursive: true, force: true });
  }
});
