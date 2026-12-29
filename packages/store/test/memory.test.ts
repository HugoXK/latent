import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { MemoryImportError, SCHEMA_VERSION, Store } from "../src/index.js";
import type { MemoryExport } from "../src/index.js";
import { createEdge, developEdges } from "@latent/core";
import type { Fragment, Idea, MemoryEdge } from "@latent/core";

const NOW = "2026-11-27T00:00:00.000Z";

const fragment: Fragment = {
  id: "frg_memory0001",
  captured_at: NOW,
  kind: "text",
  content: "soil microbial biosensor for heavy metals",
  privacy: "private",
  schema_version: "1.0.0",
};

const idea: Idea = {
  id: "idea_memory0001",
  version: 1,
  fragment_ids: [fragment.id],
  title: "Soil biosensor",
  one_liner: "detect heavy metals with a soil community",
  status: "developed",
  hypotheses: [
    {
      id: "hyp_1",
      variant: "conservative",
      statement: "use the community as a whole-cell sensor",
      confidence: 0.4,
      confidence_basis: "C",
    },
  ],
  assumptions: [],
  claims: [],
  schema_version: "1.0.0",
};

function edge(
  id: string,
  fromId: string,
  toId: string,
  ownerId = "local",
): MemoryEdge {
  return createEdge(
    {
      id,
      owner_id: ownerId,
      from: { type: "fragment", id: fromId },
      to: { type: "idea", id: toId },
      relation: "derived_from",
      provenance: "develop",
    },
    NOW,
  );
}

test("a new store reports the current schema version", () => {
  const store = new Store(":memory:");
  try {
    assert.equal(store.schemaVersion(), SCHEMA_VERSION);
  } finally {
    store.close();
  }
});

test("migrations and edges survive a reopen", () => {
  const dir = mkdtempSync(join(tmpdir(), "latent-memory-"));
  const path = join(dir, "latent.sqlite");
  try {
    const first = new Store(path);
    first.putFragment(fragment, "local");
    first.putIdea(idea, "local");
    first.putEdge(edge("edg_dddd0001", fragment.id, idea.id));
    first.close();

    const second = new Store(path);
    try {
      assert.equal(second.schemaVersion(), SCHEMA_VERSION);
      assert.deepEqual(second.getFragment(fragment.id, "local"), fragment);
      assert.equal(second.getEdge("edg_dddd0001", "local")?.relation, "derived_from");
    } finally {
      second.close();
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("edges and connection queries are owner-scoped", () => {
  const store = new Store(":memory:");
  try {
    store.putEdge(edge("edg_eeee0001", "frg_shared", "idea_alice", "alice"));
    store.putEdge(edge("edg_eeee0002", "frg_shared", "idea_bob", "bob"));

    assert.equal(store.listEdges({ ownerId: "alice" }).length, 1);

    const alice = store.connectionExplanation(
      { type: "fragment", id: "frg_shared" },
      { type: "idea", id: "idea_alice" },
      "alice",
    );
    assert.equal(alice.found, true);

    const cross = store.connectionExplanation(
      { type: "fragment", id: "frg_shared" },
      { type: "idea", id: "idea_alice" },
      "bob",
    );
    assert.equal(cross.found, false);

    assert.equal(store.exportMemory({ ownerId: "alice", now: NOW }).edges.length, 1);
  } finally {
    store.close();
  }
});

test("searchMemory finds ideas and live fragments", () => {
  const store = new Store(":memory:");
  try {
    store.putFragment(fragment, "local");
    store.putIdea(idea, "local");

    const hits = store.searchMemory("biosensor", "local");
    assert.deepEqual(
      hits.map((hit) => `${hit.type}:${hit.id}`).sort(),
      [`fragment:${fragment.id}`, `idea:${idea.id}`],
    );

    assert.equal(store.searchMemory("nothing-matches-this", "local").length, 0);
  } finally {
    store.close();
  }
});

test("deleting a referenced fragment blocks, then an explicit mark records the orphans", () => {
  const store = new Store(":memory:");
  try {
    store.putFragment(fragment, "local");
    store.putIdea(idea, "local");
    store.putEdge(edge("edg_ffff0001", fragment.id, idea.id));

    const blocked = store.deleteFragment(fragment.id, "local");
    assert.equal(blocked.deleted, false);
    assert.equal(blocked.reason, "in_use");
    assert.deepEqual(blocked.orphanedIdeas, [idea.id]);
    assert.notEqual(store.getFragment(fragment.id, "local"), null);

    const marked = store.deleteFragment(fragment.id, "local", { policy: "mark", now: NOW });
    assert.equal(marked.deleted, true);
    assert.equal(store.getFragment(fragment.id, "local"), null);
    assert.equal(
      store.listEdges({ ownerId: "local", node: { type: "fragment", id: fragment.id } }).length,
      0,
    );
    assert.ok(
      store
        .listEvents("local", fragment.id)
        .some((event) => event.type === "fragment.deleted"),
    );
  } finally {
    store.close();
  }
});

test("exportMemory is a deterministic open-format graph", () => {
  const store = new Store(":memory:");
  try {
    store.putEdge(edge("edg_99990002", "frg_b", "idea_b"));
    store.putEdge(edge("edg_99990001", "frg_a", "idea_a"));

    const exported = store.exportMemory({ ownerId: "local", now: NOW });
    assert.equal(exported.schema_version, "1.0.0");
    assert.equal(exported.exported_at, NOW);
    assert.deepEqual(
      exported.edges.map((item) => item.id),
      ["edg_99990001", "edg_99990002"],
    );
    assert.deepEqual(
      exported.nodes.map((node) => `${node.type}:${node.id}`),
      [
        "fragment:frg_a",
        "fragment:frg_b",
        "idea:idea_a",
        "idea:idea_b",
      ],
    );
  } finally {
    store.close();
  }
});

function memoryExportWithOneEdge(
  id: string,
  fromId: string,
  toId: string,
  ownerId = "local",
): MemoryExport {
  return {
    schema_version: "1.0.0",
    exported_at: NOW,
    owner_id: ownerId,
    nodes: [
      { type: "fragment", id: fromId },
      { type: "idea", id: toId },
    ],
    edges: [edge(id, fromId, toId, ownerId)],
  };
}

test("importMemory restores an exported graph and is idempotent", () => {
  const source = new Store(":memory:");
  const target = new Store(":memory:");
  try {
    source.putEdge(edge("edg_71100001", "frg_a", "idea_a"));
    source.putEdge(edge("edg_71100002", "frg_b", "idea_b"));
    const exported = source.exportMemory({ ownerId: "local", now: NOW });

    assert.deepEqual(target.importMemory(exported), {
      owner_id: "local",
      imported: 2,
      skipped: 0,
      conflicts: 0,
    });

    const reexported = target.exportMemory({
      ownerId: "local",
      now: "2026-12-01T00:00:00.000Z",
    });
    const { exported_at: _sourceAt, ...expected } = exported;
    const { exported_at: _targetAt, ...actual } = reexported;
    assert.deepEqual(actual, expected);

    assert.deepEqual(target.importMemory(exported), {
      owner_id: "local",
      imported: 0,
      skipped: 2,
      conflicts: 0,
    });
  } finally {
    source.close();
    target.close();
  }
});

test("importMemory counts conflicts and leaves the existing row untouched", () => {
  const store = new Store(":memory:");
  try {
    store.putEdge(edge("edg_71100003", "frg_c", "idea_c"));
    const base = store.exportMemory({ ownerId: "local", now: NOW });
    const conflicting: MemoryExport = {
      ...base,
      edges: base.edges.map((item) => ({ ...item, provenance: "manual" })),
    };
    assert.deepEqual(store.importMemory(conflicting), {
      owner_id: "local",
      imported: 0,
      skipped: 0,
      conflicts: 1,
    });
    assert.equal(store.getEdge("edg_71100003", "local")?.provenance, "develop");
  } finally {
    store.close();
  }
});

test("importMemory classifies duplicate ids inside one file entry by entry", () => {
  const store = new Store(":memory:");
  try {
    const item = edge("edg_71100004", "frg_d", "idea_d");
    const document: MemoryExport = {
      ...memoryExportWithOneEdge("edg_71100004", "frg_d", "idea_d"),
      edges: [item, { ...item, provenance: "manual" }],
    };
    assert.deepEqual(store.importMemory(document), {
      owner_id: "local",
      imported: 1,
      skipped: 0,
      conflicts: 1,
    });
    assert.equal(store.getEdge("edg_71100004", "local")?.provenance, "develop");
  } finally {
    store.close();
  }
});

test("importMemory never overwrites another owner's edge with a colliding id", () => {
  const store = new Store(":memory:");
  try {
    store.putEdge(edge("edg_71100005", "frg_e", "idea_e", "other"));
    const document = memoryExportWithOneEdge("edg_71100005", "frg_e", "idea_e");
    assert.deepEqual(store.importMemory(document), {
      owner_id: "local",
      imported: 0,
      skipped: 0,
      conflicts: 1,
    });
    assert.equal(store.getEdge("edg_71100005", "local"), null);
    assert.equal(store.getEdge("edg_71100005", "other")?.owner_id, "other");
  } finally {
    store.close();
  }
});

test("importMemory refuses invalid exports before writing", () => {
  const store = new Store(":memory:");
  try {
    const valid = memoryExportWithOneEdge("edg_71100006", "frg_f", "idea_f");
    const invalid: Array<[string, unknown]> = [
      ["not an object", null],
      ["future version", { ...valid, schema_version: "2.0.0" }],
      ["node drift", { ...valid, nodes: valid.nodes.slice(0, 1) }],
      [
        "bad edge",
        { ...valid, edges: [{ ...valid.edges[0], relation: "made_up" }] },
      ],
    ];
    for (const [label, document] of invalid) {
      assert.throws(
        () => store.importMemory(document),
        (error: unknown) =>
          error instanceof MemoryImportError &&
          error.code === "INVALID_MEMORY_EXPORT",
        label,
      );
    }
    assert.equal(store.exportMemory({ ownerId: "local", now: NOW }).edges.length, 0);
  } finally {
    store.close();
  }
});

test("importMemory refuses a target owner that differs from the file owner", () => {
  const store = new Store(":memory:");
  try {
    const document = memoryExportWithOneEdge("edg_71100007", "frg_g", "idea_g");
    assert.throws(
      () => store.importMemory(document, { ownerId: "other" }),
      (error: unknown) =>
        error instanceof MemoryImportError &&
        error.code === "MEMORY_IMPORT_OWNER_MISMATCH",
    );
    assert.equal(store.exportMemory({ ownerId: "local", now: NOW }).edges.length, 0);
    assert.equal(store.exportMemory({ ownerId: "other", now: NOW }).edges.length, 0);
  } finally {
    store.close();
  }
});

test("an existing v1 database migrates to v3 without losing fragments", () => {
  const dir = mkdtempSync(join(tmpdir(), "latent-migrate-"));
  const path = join(dir, "latent.sqlite");
  try {
    const old = new DatabaseSync(path);
    old.exec(
      `CREATE TABLE fragments (
         id TEXT PRIMARY KEY,
         captured_at TEXT NOT NULL,
         data TEXT NOT NULL
       );
       PRAGMA user_version = 1;`,
    );
    old
      .prepare("INSERT INTO fragments (id, captured_at, data) VALUES (?, ?, ?)")
      .run(fragment.id, fragment.captured_at, JSON.stringify(fragment));
    old.close();

    const store = new Store(path);
    try {
      assert.equal(store.schemaVersion(), SCHEMA_VERSION);
      assert.deepEqual(store.getFragment(fragment.id, "local"), fragment);
    } finally {
      store.close();
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("repeated develop calls upsert the same edges instead of duplicating", () => {
  const store = new Store(":memory:");
  try {
    store.putFragment(fragment, "local");
    store.putIdea(idea, "local");

    const first = developEdges({ idea, fragmentId: fragment.id, now: NOW });
    const second = developEdges({
      idea,
      fragmentId: fragment.id,
      now: "2026-11-28T00:00:00.000Z",
    });
    for (const item of first) store.putEdge(item);
    for (const item of second) store.putEdge(item);

    assert.equal(first.length, 1);
    assert.equal(
      store.listEdges({ ownerId: "local" }).length,
      first.length,
      "a repeated develop must not duplicate an edge",
    );
  } finally {
    store.close();
  }
});

test("searchMemory scopes on the row owner, not on edges", () => {
  const store = new Store(":memory:");
  try {
    store.putFragment(fragment, "local");
    store.putIdea(idea, "local");
    // No edge is written: the #198 workaround scoped search through `edges`, so a
    // node without one was invisible — a freshly captured fragment is that node.
    const mine = store.searchMemory("biosensor", "local");
    assert.deepEqual(
      mine.map((hit) => `${hit.type}:${hit.id}`).sort(),
      [`fragment:${fragment.id}`, `idea:${idea.id}`],
    );

    const other = store.searchMemory("biosensor", "bob");
    assert.deepEqual(other, [], "another owner must not see these rows");
  } finally {
    store.close();
  }
});

test("searchMemory scopes two owners in the same fixture", () => {
  const store = new Store(":memory:");
  try {
    const bobFragment: Fragment = {
      ...fragment,
      id: "frg_memory0002",
      content: "bob soil biosensor",
    };
    const bobIdea: Idea = {
      ...idea,
      id: "idea_memory0002",
      fragment_ids: [bobFragment.id],
    };
    store.putFragment(fragment, "local");
    store.putIdea(idea, "local");
    store.putFragment(bobFragment, "bob");
    store.putIdea(bobIdea, "bob");
    store.putEdge(edge("edg_scope0001", fragment.id, idea.id, "local"));
    store.putEdge(edge("edg_scope0002", bobFragment.id, bobIdea.id, "bob"));

    assert.deepEqual(
      store
        .searchMemory("biosensor", "local")
        .map((hit) => `${hit.type}:${hit.id}`)
        .sort(),
      [`fragment:${fragment.id}`, `idea:${idea.id}`],
    );
    assert.deepEqual(
      store
        .searchMemory("biosensor", "bob")
        .map((hit) => `${hit.type}:${hit.id}`)
        .sort(),
      [`fragment:${bobFragment.id}`, `idea:${bobIdea.id}`],
    );
  } finally {
    store.close();
  }
});

test("putEdge refuses an id that already names a different edge", () => {
  const store = new Store(":memory:");
  try {
    const original = edge("edg_taken001", "frg_a", "idea_a");
    store.putEdge(original);

    assert.throws(
      () => store.putEdge({ ...original, to: { type: "idea", id: "idea_b" } }),
      /EDGE_ID_CONFLICT/,
      "a foreign id must not take over an existing row",
    );

    const stored = store.getEdge("edg_taken001", "local");
    assert.deepEqual(stored?.to, { type: "idea", id: "idea_a" });
  } finally {
    store.close();
  }
});

test("a repeated develop keeps the edge's first created_at", () => {
  const store = new Store(":memory:");
  try {
    store.putFragment(fragment, "local");
    store.putIdea(idea, "local");

    const first = developEdges({ idea, fragmentId: fragment.id, now: NOW });
    const second = developEdges({
      idea,
      fragmentId: fragment.id,
      now: "2026-11-30T00:00:00.000Z",
    });
    store.putEdge(first[0]!);
    store.putEdge(second[0]!);

    const stored = store.getEdge(first[0]!.id, "local");
    assert.equal(stored?.created_at, NOW, "the first created_at must survive");
  } finally {
    store.close();
  }
});
