import test from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { EventEmitter } from "node:events";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { SCHEMA_VERSION, Store } from "../src/index.js";
import { createApplication } from "../../core/src/application.js";
import { TemplateReconstructor } from "../../adapters/src/index.js";
import { igem } from "../../vertical-igem/src/index.js";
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
          store.putIdea(idea, "local");
          store.appendEvent("idea.developed", idea.id, "local", {});
          throw boom;
        }),
      (error: unknown) => error === boom,
      "the caller's error instance is rethrown, not wrapped",
    );
    assert.equal(store.getIdea(idea.id, "local"), null, "the state write did not survive");
    assert.deepEqual(store.listEvents("local", idea.id), [], "the event write did not survive");
  } finally {
    store.close();
  }
});

test("a successful transaction() commits the state and the event together", () => {
  const store = new Store();
  try {
    const eventId = store.transaction(() => {
      store.putIdea(idea, "local");
      return store.appendEvent("idea.developed", idea.id, "local", {});
    });
    assert.deepEqual(store.getIdea(idea.id, "local"), idea);
    const events = store.listEvents("local", idea.id);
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
      store.putIdea(idea, "local");
      assert.throws(
        () => store.transaction(() => undefined),
        (error: unknown) =>
          error instanceof Error &&
          (error as Error & { code?: string }).code === "STORE_TX_NESTED",
      );
      store.appendEvent("idea.developed", idea.id, "local", {});
    });
    assert.deepEqual(store.getIdea(idea.id, "local"), idea);
    assert.equal(store.listEvents("local", idea.id).length, 1);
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
          store.putIdea(idea, "local");
          store.appendEvent("idea.developed", idea.id, "local", {});
        }),
      (error: unknown) =>
        error instanceof Error &&
        (error as Error & { code?: string }).code === "STORE_TX_ASYNC",
      "an async callback is refused instead of committing an empty transaction",
    );
    await new Promise((resolve) => setTimeout(resolve, 120));
    assert.equal(reachedAfterAwait, false, "the refused callback never resumed");
    assert.equal(store.getIdea(idea.id, "local"), null, "the async body's write never happened");
    assert.equal(store.listEvents("local", idea.id).length, 0, "no event was autocommitted");
    assert.equal(store.schemaVersion(), SCHEMA_VERSION, "the connection is still usable");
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
          store.putIdea(idea, "local");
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
    assert.equal(store.schemaVersion(), SCHEMA_VERSION, "the connection is still usable");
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
            store.putIdea(idea, "local");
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
    assert.equal(store.schemaVersion(), SCHEMA_VERSION, "the connection is still usable after the refusal");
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
    const eventId = store.appendEvent("idea.developed", idea.id, "local", { n: 1 });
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
        store.putIdea(secondIdea(), "local");
        const eventId = store.appendEvent("idea.developed", ideaId, "local");
        store.enqueueOutbox(eventId, "idea.developed", ideaId, {});
        throw new Error("injected");
      }),
    );
    assert.equal(store.getIdea(ideaId, "local"), null);
    assert.deepEqual(store.drainOutbox(), [], "no delivery row survives a rolled-back state write");
  } finally {
    store.close();
  }
});

test("a v4 database migrates to v7 with its rows intact and an empty outbox", () => {
  const dir = mkdtempSync(join(tmpdir(), "latent-159-"));
  const path = join(dir, "v4.sqlite");
  try {
    const store = new Store(path);
    store.putIdea(idea, "local");
    store.appendEvent("idea.developed", idea.id, "local", {});
    store.close();

    const raw = new DatabaseSync(path);
    raw.exec("DROP TABLE outbox");
    // Rewind #180's columns too, or the v5 migration would re-add a column the
    // build just created and the test would be asserting a shape it never had.
    raw.exec("ALTER TABLE model_usage DROP COLUMN provider_host");
    raw.exec("ALTER TABLE model_usage DROP COLUMN seed");
    // #174's snapshots table is v7; a v4 database never had it.
    raw.exec("DROP TABLE IF EXISTS snapshots");
    raw.exec("PRAGMA user_version = 4");
    raw.close();

    const migrated = new Store(path);
    try {
      assert.equal(migrated.schemaVersion(), SCHEMA_VERSION);
      assert.equal(migrated.getIdea(idea.id, "local")?.id, idea.id, "the old idea row survived");
      assert.equal(migrated.listEvents("local", idea.id).length, 1, "the old event row survived");
      assert.deepEqual(migrated.drainOutbox(), [], "history is not backfilled into the outbox");
    } finally {
      migrated.close();
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a new database reports schema version 7", () => {
  const store = new Store();
  try {
    assert.equal(store.schemaVersion(), SCHEMA_VERSION);
  } finally {
    store.close();
  }
});

function application(path = ":memory:") {
  const store = new Store(path);
  const app = createApplication({
    store,
    reconstructor: new TemplateReconstructor(),
    vertical: igem,
  });
  return { store, app };
}

function injectEventFailure(path: string, eventType: string, trigger: string): void {
  const raw = new DatabaseSync(path);
  try {
    raw.exec(
      `CREATE TRIGGER ${trigger} BEFORE INSERT ON events WHEN NEW.type='${eventType}'
       BEGIN SELECT RAISE(ABORT,'injected'); END;`,
    );
  } finally {
    raw.close();
  }
}

function answerEverything(app: ReturnType<typeof createApplication>, ideaId: string): void {
  for (const [variable, value] of [
    ["lab.bsl", "1"],
    ["lab.readers", "plate_reader"],
    ["time.summer_weeks", "10"],
    ["success.metric", "detection_limit"],
  ] as const) {
    try {
      app.answerConstraint(ideaId, variable, value);
    } catch {
      // a variable the pack does not ask is not an error for this test
    }
  }
}

test("develop leaves no idea and no outbox row when idea.developed cannot be written", async () => {
  const dir = mkdtempSync(join(tmpdir(), "latent-159-dev-"));
  const path = join(dir, "app.sqlite");
  try {
    const first = application(path);
    const fragment = first.app.capture("arsenic in soil");
    first.store.close();

    injectEventFailure(path, "idea.developed", "fail_idea_developed");

    // The developed idea has its own id, so `getIdea(fragment.id)` would be
    // null whether or not the transaction worked. Count the rows instead: this
    // assertion has to fail when `develop()` is run without its transaction.
    const rows = () => {
      const raw = new DatabaseSync(path);
      try {
        const count = (table: string) =>
          (
            raw.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get() as { n: number }
          ).n;
        return { ideas: count("ideas"), events: count("events"), outbox: count("outbox") };
      } finally {
        raw.close();
      }
    };
    const before = rows();

    const second = application(path);
    try {
      await assert.rejects(() => second.app.develop(fragment.id), /injected/);
      assert.deepEqual(rows(), before, "no idea, event or delivery row survived the refused event");
    } finally {
      second.store.close();
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("develop, decideGate and compileBrief each enqueue their own event", async () => {
  const { store, app } = application();
  try {
    const { idea } = await app.develop(app.capture("arsenic in soil").id);
    const developed = store.drainOutbox();
    assert.equal(developed.length, 1);
    assert.equal(developed[0]?.type, "idea.developed");
    store.ackOutbox(developed.map((row) => row.id));

    const gate = store.listGates(idea.id, "local")[0];
    assert.ok(gate);
    app.decideGate(idea.id, gate.id, "pass");
    const decided = store.drainOutbox();
    assert.equal(decided.length, 1, "decideGate enqueues gate.decided");
    assert.equal(decided[0]?.type, "gate.decided");
    store.ackOutbox(decided.map((row) => row.id));

    answerEverything(app, idea.id);
    for (const assumption of store.getIdea(idea.id, "local")?.assumptions ?? []) {
      app.decideAssumption(idea.id, assumption.id);
    }
    app.decideGates(idea.id, "pass");
    // The bulk path enqueues its own gate.decided row once #315 wraps it; ack it
    // here so this assertion stays about compileBrief's transaction.
    store.ackOutbox(store.drainOutbox().map((row) => row.id));
    await app.compileBrief(idea.id);
    const compiled = store.drainOutbox();
    assert.equal(
      compiled.length,
      2,
      "compileBrief enqueues claims.verified and brief.compiled",
    );
    assert.deepEqual(
      compiled.map((row) => row.type),
      ["claims.verified", "brief.compiled"],
    );
  } finally {
    store.close();
  }
});

test("decideGate does not advance the gate when gate.decided cannot be written", async () => {
  const dir = mkdtempSync(join(tmpdir(), "latent-159-gate-"));
  const path = join(dir, "app.sqlite");
  try {
    const first = application(path);
    const { idea } = await first.app.develop(first.app.capture("arsenic in soil").id);
    first.store.close();

    injectEventFailure(path, "gate.decided", "fail_gate_decided");

    const second = application(path);
    try {
      const gate = second.store.listGates(idea.id, "local")[0];
      assert.ok(gate);
      const before = second.store.listEvents("local").length;
      assert.throws(() => second.app.decideGate(idea.id, gate.id, "pass"), /injected/);
      assert.equal(second.store.listGates(idea.id, "local")[0]?.status, gate.status);
      assert.equal(second.store.listEvents("local").length, before);
    } finally {
      second.store.close();
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("compileBrief does not advance the idea when brief.compiled cannot be written", async () => {
  const dir = mkdtempSync(join(tmpdir(), "latent-159-brief-"));
  const path = join(dir, "app.sqlite");
  try {
    const first = application(path);
    const { idea } = await first.app.develop(first.app.capture("arsenic in soil").id);
    answerEverything(first.app, idea.id);
    for (const assumption of first.store.getIdea(idea.id, "local")?.assumptions ?? []) {
      first.app.decideAssumption(idea.id, assumption.id);
    }
    first.app.decideGates(idea.id, "pass");
    const versionBefore = first.store.getIdea(idea.id, "local")?.version;
    first.store.close();

    injectEventFailure(path, "brief.compiled", "fail_brief_compiled");

    const second = application(path);
    try {
      const before = second.store.listEvents("local").length;
      // `drainOutbox()` is not empty here: the events this test wrote before the
      // failure are pending. The debt is that no row *for the rolled-back
      // brief.compiled work* may outlive it, so capture the set and compare.
      const outboxBefore = second.store.drainOutbox().map((row) => row.id);
      await assert.rejects(() => second.app.compileBrief(idea.id), /injected/);
      assert.equal(second.store.getIdea(idea.id, "local")?.version, versionBefore);
      assert.equal(second.store.getBriefByIdea(idea.id, "local"), null);
      assert.equal(second.store.listEvents("local").length, before);
      assert.deepEqual(
        second.store.drainOutbox().map((row) => row.id),
        outboxBefore,
        "the rolled-back compileBrief drained a delivery row",
      );
      assert.ok(
        !second.store.drainOutbox().some((row) => row.type === "claims.verified"),
        "the claims.verified delivery row survived a rolled-back compileBrief",
      );
    } finally {
      second.store.close();
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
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
// Tell the parent the write lock is really held before it tries to take it:
// a fixed sleep races the child's startup, and a lost race makes the child's
// plain INSERT collide with the parent's row instead of testing the lock.
process.stdout.write("locked\\n");
await new Promise((resolve) => setTimeout(resolve, Number(holdMs)));
db.exec("COMMIT");
db.close();
`;

// Capture an exit code by listening *now*, before the caller can block. It takes
// only an emitter, so the window can be tested without spawning a process (#409
// B1): `exit` is emitted on an event-loop turn, so only a listener that is
// already attached when the event fires can see it.
function captureExit(child: Pick<EventEmitter, "on">): Promise<number | null> {
  return new Promise<number | null>((resolve) => child.on("exit", (code) => resolve(code)));
}

function holdWriteTransaction(path: string, holdMs: number, ideaId: string) {
  const child = spawn(
    process.execPath,
    ["--input-type=module", "-e", HOLD_SCRIPT, path, String(holdMs), ideaId],
    { stdio: ["ignore", "pipe", "inherit"] },
  );
  // Capture the exit code at spawn: a caller that blocks synchronously past the
  // holder's exit (the store transaction below does) otherwise attaches its
  // listener after the event has fired and waits forever (#408, the macOS
  // `cancelledByParent` in job 145424121584).
  const exited = captureExit(child);
  const ready = new Promise<void>((resolve, reject) => {
    let seen = "";
    child.stdout.setEncoding("utf8");
    child.stdout.on("data", (chunk: string) => {
      seen += chunk;
      if (seen.includes("locked")) resolve();
    });
    // Reject `ready` from the same captured exit. This chain is discarded on
    // purpose and `reject` cannot throw, so the `.catch` only makes an
    // unexpected rejection explicit instead of letting it escape as unhandled
    // when a caller returns `ready` without awaiting it (#409 N2).
    void exited
      .then((code) => {
        if (!seen.includes("locked")) {
          reject(new Error(`holder exited ${code} before taking the lock: ${seen}`));
        }
      })
      .catch(() => undefined);
  });
  return { child, ready, exited };
}

test("a second connection's write transaction does not lose the first one's event", async () => {
  const dir = mkdtempSync(join(tmpdir(), "latent-159-conc-"));
  const path = join(dir, "concurrent.sqlite");
  const subject = "idea_txconcurrent";
  const store = new Store(path);
  try {
    const { ready, exited } = holdWriteTransaction(path, 250, subject);
    await ready;
    await new Promise((resolve) => setTimeout(resolve, 100));
    store.transaction(() => {
      store.putIdea({ ...idea, id: subject, version: 9 }, "local");
      store.appendEvent("idea.revised", subject, "local");
    });
    const exitCode = await exited;
    assert.equal(exitCode, 0, "neither writer hit SQLITE_BUSY");
    assert.equal(store.listEvents("local", subject).length, 2, "both events survived");
    assert.equal(store.getIdea(subject, "local")?.version, 9, "the later commit wins the row");
  } finally {
    store.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("captureExit sees an exit emitted with no listener attached yet (#408, #409)", async () => {
  const emitter = new EventEmitter();
  // Capture first: that is the whole fix, and the listener now exists before the
  // event can fire.
  const captured = captureExit(emitter);

  // Emit inside a synchronous block, where no event-loop turn runs, so a
  // listener attached afterwards cannot see the event.
  emitter.emit("exit", 0);

  // The control: the old shape, attached only now, must never fire. This is the
  // property the integration test below cannot assert, because a spawned child's
  // `exit` is delivered on an event-loop turn and a late listener can still catch
  // it.
  let late = 0;
  emitter.on("exit", () => {
    late += 1;
  });

  let guard: NodeJS.Timeout | undefined;
  try {
    const settled = await Promise.race([
      captured,
      new Promise<"timeout">((resolve) => {
        guard = setTimeout(() => resolve("timeout"), 500);
      }),
    ]);
    assert.equal(settled, 0, "the exit emitted before the await is captured");
  } finally {
    if (guard) clearTimeout(guard);
  }
  assert.equal(late, 0, "a listener attached after the emit never sees it");
});

test("the holder's exit is captured at spawn, so a synchronous block cannot lose it (#408)", async () => {
  const dir = mkdtempSync(join(tmpdir(), "latent-159-exit-"));
  const path = join(dir, "exit.sqlite");
  const store = new Store(path);
  try {
    const { ready, exited } = holdWriteTransaction(path, 50, "idea_txexitcapture");
    await ready;
    // End-to-end only: block synchronously past the 50ms hold, so the exit is
    // already pending when the captured promise is awaited. The discriminating
    // assertion is the non-spawning case above.
    const until = Date.now() + 200;
    while (Date.now() < until) {
      // deliberately empty: the point is that no event-loop turn runs here
    }
    assert.equal(await exited, 0, "the holder's exit is observed after a synchronous block");
  } finally {
    store.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("develop's await does not hold the write lock: another connection writes meanwhile", async () => {
  const dir = mkdtempSync(join(tmpdir(), "latent-159-await-"));
  const path = join(dir, "await.sqlite");
  const subject = "idea_txduringawait";
  const store = new Store(path);
  const slow = new TemplateReconstructor();
  const app = createApplication({
    store,
    reconstructor: {
      async reconstruct(input) {
        await new Promise((resolve) => setTimeout(resolve, 400));
        return slow.reconstruct(input);
      },
    },
    vertical: igem,
  });
  try {
    const fragment = app.capture("arsenic in soil");
    const pending = app.develop(fragment.id);
    await new Promise((resolve) => setTimeout(resolve, 100));
    const { ready, exited } = holdWriteTransaction(path, 50, subject);
    await ready;
    const started = Date.now();
    const exitCode = await exited;
    assert.equal(exitCode, 0, "the other writer finished instead of hitting busy_timeout");
    assert.ok(Date.now() - started < 2000, "it did not wait out the 5s busy_timeout");
    await pending;
    assert.ok(store.listEvents("local", subject).length >= 1);
  } finally {
    store.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("the outbox payload is the event's own data, not a subset, at every write site", async () => {
  const dir = mkdtempSync(join(tmpdir(), "latent-159-payload-"));
  const path = join(dir, "app.sqlite");
  try {
    const instance = application(path);
    const { idea: developed } = await instance.app.develop(
      instance.app.capture("arsenic in soil").id,
    );
    const gates = instance.store.listGates(developed.id, "local");
    assert.ok(gates.length > 0);
    for (const gate of gates) {
      instance.app.decideGate(developed.id, gate.id, "pass");
    }
    answerEverything(instance.app, developed.id);
    for (const assumption of instance.store.getIdea(developed.id, "local")?.assumptions ?? []) {
      instance.app.decideAssumption(developed.id, assumption.id);
    }
    await instance.app.compileBrief(developed.id);

    const events = new Map(instance.store.listEvents("local", developed.id).map((e) => [e.id, e]));
    const pending = instance.store.drainOutbox();
    assert.equal(
      pending.length,
      gates.length + 3,
      "one row per event of the three wrapped sites (develop, claims.verified, brief.compiled)",
    );
    for (const row of pending) {
      const event = events.get(row.event_id);
      assert.ok(event, `outbox row ${row.id} points at an event that does not exist`);
      assert.equal(row.type, event.type);
      // A consumer delivering from the outbox must ship the same payload the
      // audit row records for that event id, otherwise the delivery and the
      // record disagree about what was sent (#159 review).
      assert.deepEqual(
        row.payload,
        event.data,
        `${row.type} delivers a payload the audit row does not record`,
      );
    }
    instance.store.close();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("decideGates commits every gate and its bulk gate.decided event together", async () => {
  const dir = mkdtempSync(join(tmpdir(), "latent-159-bulk-"));
  const path = join(dir, "app.sqlite");
  try {
    const first = application(path);
    const { idea } = await first.app.develop(first.app.capture("arsenic in soil").id);
    answerEverything(first.app, idea.id);
    const before = first.store.listGates(idea.id, "local").map((g) => g.status);
    const eventsBefore = first.store.listEvents("local").length;
    first.store.close();

    injectEventFailure(path, "gate.decided", "fail_bulk_gate_decided");

    const second = application(path);
    try {
      // The events written before the failure are still pending, so the debt is
      // about the rolled-back bulk decision adding or draining a row, not about
      // an empty queue.
      const outboxBefore = second.store.drainOutbox().map((row) => row.id);
      assert.throws(() => second.app.decideGates(idea.id, "pass"), /injected/);
      assert.ok(
        !second.store.drainOutbox().some((row) => row.type === "gate.decided"),
        "the gate.decided delivery row survived a rolled-back decideGates",
      );
      assert.deepEqual(
        second.store.drainOutbox().map((row) => row.id),
        outboxBefore,
        "the rolled-back decideGates drained a delivery row",
      );
      assert.deepEqual(
        second.store.listGates(idea.id, "local").map((g) => g.status),
        before,
        "a refused event must not leave decided gate rows behind",
      );
      assert.equal(second.store.listEvents("local").length, eventsBefore);
    } finally {
      second.store.close();
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("decideGates enqueues the bulk gate.decided event with its full payload", async () => {
  const dir = mkdtempSync(join(tmpdir(), "latent-159-bulk-outbox-"));
  const path = join(dir, "app.sqlite");
  try {
    const instance = application(path);
    const { idea } = await instance.app.develop(instance.app.capture("arsenic in soil").id);
    answerEverything(instance.app, idea.id);
    instance.app.decideGates(idea.id, "pass", { reason: "all read" });

    const rows = instance.store.drainOutbox().filter((row) => row.type === "gate.decided");
    assert.equal(rows.length, 1, "the bulk path must not be silent while the single path enqueues");
    const event = instance.store.listEvents("local", idea.id).find((e) => e.id === rows[0]?.event_id);
    assert.ok(event, "the outbox row must point at a real event");
    assert.deepEqual(rows[0]?.payload, event.data);
    instance.store.close();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

// --- #283: the purge, and the rollback-drain debt #315 left here -------------

const PURGE_SUBJECT = "idea_txpurge01";

/** A delivery row is one per event id, so the fixture has to enqueue them. */
function purgeFixture(path: string) {
  const store = new Store(path);
  const old = new Date(Date.now() - 30 * 24 * 60 * 60 * 1000).toISOString();
  const { first, second } = store.transaction(() => {
    store.putIdea({ ...idea, id: PURGE_SUBJECT, version: 1 }, "local");
    const developed = store.appendEvent("idea.developed", PURGE_SUBJECT, "local", { n: 1 }, old);
    store.enqueueOutbox(developed, "idea.developed", PURGE_SUBJECT, { n: 1 }, old);
    const compiled = store.appendEvent("brief.compiled", PURGE_SUBJECT, "local", { n: 2 }, old);
    store.enqueueOutbox(compiled, "brief.compiled", PURGE_SUBJECT, { n: 2 }, old);
    return { first: developed, second: compiled };
  });
  return { store, first, second, old };
}

/** Counts read on a second connection, so they never go through the store's API. */
function purgeCounts(path: string) {
  const raw = new DatabaseSync(path);
  try {
    const count = (sql: string) =>
      Number((raw.prepare(sql).get() as { n: number | bigint } | undefined)?.n ?? -1);
    return {
      events: count("SELECT COUNT(*) AS n FROM events"),
      outbox: count("SELECT COUNT(*) AS n FROM outbox"),
      delivered: count("SELECT COUNT(*) AS n FROM outbox WHERE delivered_at IS NOT NULL"),
      // `outbox.id` is the event id and no foreign key cascades, so a survived
      // delivery row shows up here as a row whose event is already gone.
      orphans: count(
        "SELECT COUNT(*) AS n FROM outbox o LEFT JOIN events e ON e.id = o.id WHERE e.id IS NULL",
      ),
    };
  } finally {
    raw.close();
  }
}

test("a purge takes each purged event's outbox row with it and leaves no orphan (#283)", () => {
  const dir = mkdtempSync(join(tmpdir(), "latent-283-orphan-"));
  const path = join(dir, "app.sqlite");
  const { store, first, second } = purgeFixture(path);
  try {
    const before = purgeCounts(path);
    assert.equal(before.events, 2);
    assert.equal(before.outbox, 2, "the fixture enqueued one delivery row per event");
    const report = store.purgeAuditEvents("local", { windowDays: 1 });
    assert.equal(report.deleted, 2, "both aged events are past a one-day window");
    const after = purgeCounts(path);
    assert.equal(after.events, 0);
    assert.equal(
      after.outbox,
      0,
      `the outbox rows for ${first} and ${second} outlived the events they prove`,
    );
    assert.equal(after.orphans, 0, "an outbox row points at an event that no longer exists");
    assert.deepEqual(store.listEvents("local", PURGE_SUBJECT), []);
  } finally {
    store.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a purge deletes an acked outbox row exactly like a pending one (#283)", () => {
  const dir = mkdtempSync(join(tmpdir(), "latent-283-acked-"));
  const path = join(dir, "app.sqlite");
  const { store, first, second } = purgeFixture(path);
  try {
    assert.equal(store.ackOutbox([first]), 1);
    const before = purgeCounts(path);
    // Guard the premise: one row was delivered, one is still pending. If the ack
    // had not landed, `delivered_at` would be NULL on both and this test would
    // pass on a store that never consulted the column either way.
    assert.equal(before.delivered, 1);
    assert.deepEqual(
      store.drainOutbox().map((row) => row.id),
      [second],
      "only the unacked row is pending",
    );
    assert.equal(store.purgeAuditEvents("local", { windowDays: 1 }).deleted, 2);
    const after = purgeCounts(path);
    assert.equal(after.outbox, 0, "the acked row was deleted with its event, not retained");
    assert.equal(after.orphans, 0);
    assert.equal(after.events, 0);
  } finally {
    store.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a dry run reports the same selection and deletes no event and no outbox row (#283)", () => {
  const dir = mkdtempSync(join(tmpdir(), "latent-283-dry-"));
  const path = join(dir, "app.sqlite");
  const { store } = purgeFixture(path);
  try {
    const before = purgeCounts(path);
    const report = store.purgeAuditEvents("local", { windowDays: 1, dryRun: true });
    assert.equal(report.dry_run, true);
    assert.equal(report.would_delete, 2);
    assert.equal(report.deleted, 0);
    assert.deepEqual(purgeCounts(path), before, "a dry run changed a row count");
    assert.equal(store.drainOutbox().length, 2, "a dry run acked a delivery row");
    // The selection is the same one a real purge makes, not an empty one.
    assert.equal(store.purgeAuditEvents("local", { windowDays: 1 }).deleted, 2);
  } finally {
    store.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a purge that throws inside its transaction rolls back and does not drain the outbox (#283)", () => {
  const dir = mkdtempSync(join(tmpdir(), "latent-283-rollback-"));
  const path = join(dir, "app.sqlite");
  const { store } = purgeFixture(path);
  try {
    const before = purgeCounts(path);
    assert.equal(before.events, 2);
    assert.equal(before.outbox, 2);
    // Fail the second statement of the purge's transaction, after it has already
    // deleted the outbox rows: exactly the window where "outbox first, event
    // second" would leak a drained delivery if the two were not one transaction.
    const trigger = new DatabaseSync(path);
    try {
      trigger.exec(
        "CREATE TRIGGER fail_purge BEFORE DELETE ON events BEGIN SELECT RAISE(ABORT,'injected'); END;",
      );
    } finally {
      trigger.close();
    }
    assert.throws(() => store.purgeAuditEvents("local", { windowDays: 1 }), /injected/);
    const after = purgeCounts(path);
    assert.deepEqual(after, before, "the rolled-back purge drained a delivery row");
    assert.equal(after.outbox, 2, "both outbox rows came back with their events");
    assert.equal(after.orphans, 0);

    // The store is usable again: no open-transaction marker and no write lock
    // survived the failed purge.
    const fresh = store.transaction(() => {
      const id = store.appendEvent("idea.revised", PURGE_SUBJECT, "local", { after: true });
      store.enqueueOutbox(id, "idea.revised", PURGE_SUBJECT, { after: true });
      return id;
    });
    assert.ok(store.listEvents("local", PURGE_SUBJECT).some((event) => event.id === fresh));

    const drop = new DatabaseSync(path);
    try {
      drop.exec("DROP TRIGGER fail_purge");
    } finally {
      drop.close();
    }
    assert.equal(
      store.purgeAuditEvents("local", { windowDays: 1 }).deleted,
      2,
      "the two aged events are still purgeable after the rollback",
    );
    const end = purgeCounts(path);
    assert.equal(end.events, 1, "the fresh event is inside the window and is kept");
    assert.equal(end.outbox, 1, "only the fresh event's delivery row is left");
    assert.equal(end.orphans, 0);
  } finally {
    store.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a v6 database migrates to v7 and keeps the usage row #180 wrote", () => {
  const dir = mkdtempSync(join(tmpdir(), "latent-174-"));
  const path = join(dir, "v6.sqlite");
  try {
    const store = new Store(path);
    store.record({
      job_id: "job_v6",
      model: "test-model",
      prompt_tokens: 100,
      completion_tokens: 50,
      cost_cny: 0.15,
      at: "2026-12-02T10:00:00.000Z",
      outcome: "accepted",
      provider_host: "api.example.test",
      seed: 4242,
    });
    assert.equal(store.schemaVersion(), SCHEMA_VERSION);
    store.close();

    // Rewind to the shape a build before #174 left behind: no snapshots table,
    // and a version that says only the five migrations up to #180 ran. A v4
    // database re-runs every step, so it cannot catch a migration inserted
    // ahead of the v6 step the way a real v6 database catches it.
    const raw = new DatabaseSync(path);
    raw.exec("DROP TABLE snapshots");
    raw.exec("PRAGMA user_version = 6");
    raw.close();

    const migrated = new Store(path);
    try {
      assert.equal(migrated.schemaVersion(), SCHEMA_VERSION);
      assert.deepEqual(migrated.listSnapshotHashes(), [], "the new table is empty, not backfilled");
      const rows = migrated.listModelUsage({ jobId: "job_v6" });
      assert.equal(rows.length, 1, "the usage row survived the migration");
      assert.equal(rows[0]?.provider_host, "api.example.test");
      assert.equal(rows[0]?.seed, 4242);
    } finally {
      migrated.close();
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
