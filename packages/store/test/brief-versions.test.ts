import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { fileURLToPath } from "node:url";
import { Worker } from "node:worker_threads";
import { Store } from "../src/index.js";
import type { Brief, Idea, Spec } from "@latent/core";

/**
 * #191 AC1: a compiled brief is not reversible — `putBrief` upserts one row per
 * idea, so a recompile silently replaces what the user read. These cases pin the
 * append-only history at the store boundary: version allocation, the SQL-level
 * triggers that make append-only a property of the file, and the concurrent
 * append the `IMMEDIATE` transaction exists to serialise.
 */

const briefFixture = JSON.parse(
  readFileSync(
    fileURLToPath(new URL("../../../data/fixtures/brief/valid.json", import.meta.url)),
    "utf8",
  ),
) as Brief;

const ideaFixture = JSON.parse(
  readFileSync(
    fileURLToPath(new URL("../../../data/fixtures/idea/valid.json", import.meta.url)),
    "utf8",
  ),
) as Idea;

const specFixture = JSON.parse(
  readFileSync(
    fileURLToPath(new URL("../../../data/fixtures/spec/valid.json", import.meta.url)),
    "utf8",
  ),
) as Spec;

/**
 * `#165`: version history is scoped through its idea's owner, so a history row
 * needs its head row to exist. Seeding the idea is what makes the store-level
 * fixture a real idea's history rather than an unreadable orphan.
 */
function seedIdea(store: Store): Store {
  store.putIdea(ideaFixture, "local");
  return store;
}

function specVariant(oneLiner: string): Spec {
  return { ...specFixture, one_liner: oneLiner };
}

function variant(oneLiner: string): Brief {
  return { ...briefFixture, one_liner: oneLiner };
}

test("compiling the same idea twice keeps both versions", () => {
  const store = seedIdea(new Store(":memory:"));
  try {
    const first = store.appendBriefVersion(variant("first reading of the idea"), "local");
    const second = store.appendBriefVersion(variant("second reading of the idea"), "local");
    assert.deepEqual([first, second], [1, 2]);

    const versions = store.getBriefVersions(briefFixture.idea_id, "local");
    assert.equal(versions.length, 2, "a recompile must not replace the earlier brief");
    assert.deepEqual(
      versions.map((entry) => entry.version),
      [1, 2],
    );
    assert.equal(versions[0]?.brief.one_liner, "first reading of the idea");
    assert.equal(versions[1]?.brief.one_liner, "second reading of the idea");
  } finally {
    store.close();
  }
});

test("a version can be read back by number", () => {
  const store = seedIdea(new Store(":memory:"));
  try {
    store.appendBriefVersion(variant("first"), "local");
    store.appendBriefVersion(variant("second"), "local");
    assert.equal(store.getBriefVersion(briefFixture.idea_id, 1, "local")?.one_liner, "first");
    assert.equal(store.getBriefVersion(briefFixture.idea_id, 2, "local")?.one_liner, "second");
    assert.equal(store.getBriefVersion(briefFixture.idea_id, 9, "local"), null);
  } finally {
    store.close();
  }
});

test("the history refuses an UPDATE or DELETE even from SQL", () => {
  const dir = mkdtempSync(join(tmpdir(), "latent-brief-versions-"));
  const path = join(dir, "store.db");
  try {
    const store = seedIdea(new Store(path));
    store.appendBriefVersion(variant("first"), "local");
    store.close();

    const raw = new DatabaseSync(path);
    try {
      assert.throws(
        () => raw.exec("UPDATE brief_versions SET body = '{}'"),
        /append-only/,
        "append-only is a property of the file, not only of the code that writes it",
      );
      assert.throws(() => raw.exec("DELETE FROM brief_versions"), /append-only/);
    } finally {
      raw.close();
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("an INSERT OR REPLACE cannot rewrite history", () => {
  const dir = mkdtempSync(join(tmpdir(), "latent-brief-replace-"));
  const path = join(dir, "store.db");
  try {
    const store = seedIdea(new Store(path));
    store.appendBriefVersion(variant("first"), "local");
    store.appendSpecVersion(specVariant("first spec"), "local");
    store.close();

    const raw = new DatabaseSync(path);
    try {
      for (const [table, id] of [
        ["brief_versions", `${briefFixture.id}@1`],
        ["spec_versions", `${specFixture.id}@1`],
      ] as const) {
        assert.throws(
          () =>
            raw
              .prepare(
                `INSERT OR REPLACE INTO ${table} (id, idea_id, version, body, created_at)
                 VALUES (?, ?, 1, '{"one_liner":"replaced"}', '2026-01-01T00:00:00Z')`,
              )
              .run(id, table === "brief_versions" ? briefFixture.idea_id : specFixture.idea_id),
          /append-only/,
          `REPLACE must not bypass the trigger on ${table}`,
        );
        const row = raw
          .prepare(`SELECT body FROM ${table} WHERE id = ?`)
          .get(id) as { body: string };
        assert.notEqual(JSON.parse(row.body).one_liner, "replaced");
      }
    } finally {
      raw.close();
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("getBriefByIdea follows the latest appended version", () => {
  const store = seedIdea(new Store(":memory:"));
  try {
    store.putBrief(variant("legacy row"), "local");
    assert.equal(
      store.getBriefByIdea(briefFixture.idea_id, "local")?.one_liner,
      "legacy row",
      "a pre-#191 row with no history is still readable",
    );
    store.appendBriefVersion(variant("first"), "local");
    store.appendBriefVersion(variant("second"), "local");
    store.appendBriefVersion(variant("undo back to first"), "local");
    assert.equal(store.getBriefByIdea(briefFixture.idea_id, "local")?.one_liner, "undo back to first");
  } finally {
    store.close();
  }
});

test("a refused brief append leaves the history unchanged", () => {
  const store = seedIdea(new Store(":memory:"));
  try {
    assert.throws(
      () => store.appendBriefVersion({ ...variant("invalid"), one_liner: "" }, "local"),
      /brief failed schema validation/,
    );
    assert.deepEqual(store.getBriefVersions(briefFixture.idea_id, "local"), []);

    store.appendBriefVersion(variant("only version"), "local");
    assert.throws(
      () => store.appendBriefVersion({ ...variant("invalid"), one_liner: "" }, "local"),
      /brief failed schema validation/,
    );
    assert.deepEqual(
      store.getBriefVersions(briefFixture.idea_id, "local").map((entry) => entry.version),
      [1],
      "the refused append allocated no version",
    );
  } finally {
    store.close();
  }
});

test("a spec compile keeps its versions too, and refuses one that does not validate", () => {
  const store = seedIdea(new Store(":memory:"));
  try {
    assert.deepEqual(
      [
        store.appendSpecVersion(specVariant("first spec reading"), "local"),
        store.appendSpecVersion(specVariant("second spec reading"), "local"),
      ],
      [1, 2],
    );
    const versions = store.getSpecVersions(specFixture.idea_id, "local");
    assert.deepEqual(
      versions.map((entry) => [entry.version, entry.spec.one_liner]),
      [
        [1, "first spec reading"],
        [2, "second spec reading"],
      ],
    );
    assert.equal(store.getSpecVersion(specFixture.idea_id, 2, "local")?.one_liner, "second spec reading");
    assert.equal(store.getSpecVersion(specFixture.idea_id, 9, "local"), null);

    // A compile is only kept when it validates: the schema, not the caller, is the
    // gate, so a hand-built spec cannot enter the history.
    assert.throws(
      () => store.appendSpecVersion({ ...specVariant("broken"), tests: [] }, "local"),
      /spec failed schema validation/,
    );
    assert.equal(store.getSpecVersions(specFixture.idea_id, "local").length, 2);
  } finally {
    store.close();
  }
});

const APPEND_WORKER = `
import { parentPort, workerData } from "node:worker_threads";
const { Store } = await import(workerData.module);
const store = new Store(workerData.path);
parentPort.postMessage("ready");
Atomics.wait(new Int32Array(workerData.barrier), 0, 0);
try {
  parentPort.postMessage({ version: store.appendSpecVersion(workerData.spec, "local") });
} catch (error) {
  parentPort.postMessage({ error: String(error) });
} finally {
  store.close();
}
`;

test("concurrent spec appends allocate contiguous versions", async () => {
  const dir = mkdtempSync(join(tmpdir(), "latent-spec-append-"));
  const path = join(dir, "store.db");
  const count = 8;
  const barrier = new SharedArrayBuffer(4);
  const gate = new Int32Array(barrier);
  const seed = seedIdea(new Store(path));
  seed.close();
  const workers = Array.from(
    { length: count },
    () =>
      new Worker(APPEND_WORKER, {
        eval: true,
        execArgv: ["--import", "tsx"],
        workerData: {
          module: new URL("../src/index.ts", import.meta.url).href,
          path,
          barrier,
          spec: specVariant("concurrent spec"),
        },
      }),
  );
  try {
    // Every worker has opened its own connection before any of them allocates
    // a version, so the eight SELECT-then-INSERT pairs really do interleave.
    await Promise.all(
      workers.map(
        (worker) =>
          new Promise<void>((resolve, reject) => {
            const onMessage = (message: unknown) => {
              if (message === "ready") {
                worker.off("message", onMessage);
                resolve();
              }
            };
            worker.on("message", onMessage);
            worker.once("error", reject);
          }),
      ),
    );
    const results = workers.map(
      (worker) =>
        new Promise<{ version?: number; error?: string }>((resolve, reject) => {
          worker.once("message", (message) => resolve(message));
          worker.once("error", reject);
        }),
    );
    Atomics.store(gate, 0, 1);
    Atomics.notify(gate, 0, count);
    const appended = await Promise.all(results);
    assert.deepEqual(appended.filter((entry) => entry.error), [], "every append succeeded");
    assert.deepEqual(
      appended.map((entry) => entry.version).sort((a, b) => (a ?? 0) - (b ?? 0)),
      Array.from({ length: count }, (_, index) => index + 1),
      "versions are contiguous, with no UNIQUE violation",
    );
  } finally {
    await Promise.all(workers.map((worker) => worker.terminate()));
    rmSync(dir, { recursive: true, force: true });
  }
});
