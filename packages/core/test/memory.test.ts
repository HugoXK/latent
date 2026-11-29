import test from "node:test";
import assert from "node:assert/strict";
import {
  CONNECTIVITY_RELATIONS,
  MemoryEdgeError,
  SEMANTIC_RELATIONS,
  assertValid,
  createEdge,
  developEdges,
  explainConnection,
  stableEdgeId,
} from "../src/index.js";
import type { Idea, MemoryEdge } from "../src/index.js";

const NOW = "2026-11-27T00:00:00.000Z";

function makeEdge(
  id: string,
  fromId: string,
  toId: string,
  relation: MemoryEdge["relation"] = "derived_from",
  deletedAt: string | null = null,
): MemoryEdge {
  return {
    id,
    owner_id: "local",
    from: { type: "fragment", id: fromId },
    to: { type: "idea", id: toId },
    relation,
    weight: 1,
    provenance: "test",
    created_at: NOW,
    deleted_at: deletedAt,
    schema_version: "1.0.0",
  };
}

test("createEdge produces a schema-valid typed edge", () => {
  const edge = createEdge(
    {
      owner_id: "local",
      from: { type: "fragment", id: "frg_00000001" },
      to: { type: "idea", id: "idea_00000001" },
      relation: "derived_from",
      provenance: "develop",
    },
    NOW,
  );

  assert.equal(edge.created_at, NOW);
  assert.equal(edge.weight, 1);
  assert.equal(edge.schema_version, "1.0.0");
  assert.match(edge.id, /^edg_[a-z0-9]{8,}$/);
  assert.doesNotThrow(() => assertValid("edge", edge));
});

test("createEdge rejects a self edge, empty provenance and a bad weight", () => {
  const base = {
    owner_id: "local",
    from: { type: "fragment" as const, id: "frg_00000001" },
    to: { type: "idea" as const, id: "idea_00000001" },
    relation: "references" as const,
    provenance: "test",
  };

  assert.throws(
    () => createEdge({ ...base, to: base.from }, NOW),
    (error: unknown) =>
      error instanceof MemoryEdgeError && error.code === "SELF_EDGE",
  );
  assert.throws(
    () => createEdge({ ...base, provenance: "   " }, NOW),
    (error: unknown) =>
      error instanceof MemoryEdgeError && error.code === "PROVENANCE_REQUIRED",
  );
  assert.throws(
    () => createEdge({ ...base, weight: 2 }, NOW),
    (error: unknown) =>
      error instanceof MemoryEdgeError && error.code === "WEIGHT_OUT_OF_RANGE",
  );
});

test("explainConnection finds a deterministic two-hop path", () => {
  const first = makeEdge("edg_aaaa0001", "frg_1", "idea_1");
  const second: MemoryEdge = {
    ...makeEdge("edg_aaaa0002", "idea_1", "clm_1", "references"),
    from: { type: "idea", id: "idea_1" },
    to: { type: "claim", id: "clm_1" },
  };

  const result = explainConnection(
    [second, first],
    { type: "fragment", id: "frg_1" },
    { type: "claim", id: "clm_1" },
    3,
  );

  assert.equal(result.found, true);
  assert.equal(result.depth, 2);
  assert.deepEqual(
    result.path.map((step) => step.edge.id),
    ["edg_aaaa0001", "edg_aaaa0002"],
  );
  assert.deepEqual(
    result.path.map((step) => step.direction),
    ["forward", "forward"],
  );
});

test("explainConnection honours maxDepth and ignores deleted edges", () => {
  const first = makeEdge("edg_bbbb0001", "frg_1", "idea_1");
  const second: MemoryEdge = {
    ...makeEdge("edg_bbbb0002", "idea_1", "clm_1", "references"),
    from: { type: "idea", id: "idea_1" },
    to: { type: "claim", id: "clm_1" },
  };

  const shallow = explainConnection(
    [first, second],
    { type: "fragment", id: "frg_1" },
    { type: "claim", id: "clm_1" },
    1,
  );
  assert.equal(shallow.found, false);

  const deleted = explainConnection(
    [first, { ...second, deleted_at: NOW }],
    { type: "fragment", id: "frg_1" },
    { type: "claim", id: "clm_1" },
    3,
  );
  assert.equal(deleted.found, false);
});

test("explainConnection returns depth 0 for the same node", () => {
  const result = explainConnection(
    [],
    { type: "idea", id: "idea_1" },
    { type: "idea", id: "idea_1" },
    3,
  );
  assert.equal(result.found, true);
  assert.equal(result.depth, 0);
  assert.deepEqual(result.path, []);
});

test("developEdges links the fragment, claims and gates to the idea", () => {
  const idea: Idea = {
    id: "idea_00000001",
    version: 1,
    fragment_ids: ["frg_00000001"],
    title: "t",
    one_liner: "o",
    status: "developed",
    hypotheses: [],
    assumptions: [],
    claims: ["clm_00000001"],
    gate_ids: ["gate_00000001"],
    schema_version: "1.0.0",
  };

  const edges = developEdges({
    idea,
    fragmentId: "frg_00000001",
    now: NOW,
  });

  assert.deepEqual(
    edges.map((edge) => `${edge.from.type}:${edge.to.type}:${edge.relation}`),
    [
      "fragment:idea:derived_from",
      "idea:claim:references",
      "idea:gate:references",
    ],
  );
  for (const edge of edges) {
    assert.equal(edge.created_at, NOW);
    assert.doesNotThrow(() => assertValid("edge", edge));
  }
});

test("stableEdgeId is deterministic, owner-scoped and schema-valid", () => {
  const from = { type: "fragment" as const, id: "frg_1" };
  const to = { type: "idea" as const, id: "idea_1" };
  const first = stableEdgeId("local", from, to, "derived_from");
  const second = stableEdgeId("local", from, to, "derived_from");
  assert.equal(first, second);
  assert.match(first, /^edg_[a-z0-9]{8,}$/);
  assert.notEqual(first, stableEdgeId("bob", from, to, "derived_from"));
  assert.notEqual(first, stableEdgeId("local", from, to, "references"));
});

test("developEdges mints stable ids and names the source in provenance", () => {
  const idea: Idea = {
    id: "idea_00000001",
    version: 1,
    fragment_ids: ["frg_00000001"],
    title: "t",
    one_liner: "o",
    status: "developed",
    hypotheses: [],
    assumptions: [],
    claims: ["clm_00000001"],
    gate_ids: ["gate_00000001"],
    schema_version: "1.0.0",
  };

  const first = developEdges({ idea, fragmentId: "frg_00000001", now: NOW });
  const second = developEdges({
    idea,
    fragmentId: "frg_00000001",
    now: "2026-11-28T00:00:00.000Z",
  });

  assert.deepEqual(
    first.map((edge) => edge.id),
    second.map((edge) => edge.id),
  );
  assert.equal(new Set(first.map((edge) => edge.id)).size, first.length);
  assert.deepEqual(
    first.map((edge) => edge.provenance),
    [
      "develop:frg_00000001",
      "develop:clm_00000001",
      "develop:gate_00000001",
    ],
  );
});

test("a contradiction is not an ordinary connectivity path", () => {
  const derived = makeEdge("edg_cccc0001", "frg_1", "idea_1");
  const reference: MemoryEdge = {
    ...makeEdge("edg_cccc0002", "idea_1", "clm_1", "references"),
    from: { type: "idea", id: "idea_1" },
    to: { type: "claim", id: "clm_1" },
  };
  const contradiction: MemoryEdge = {
    ...makeEdge("edg_cccc0003", "clm_1", "clm_2", "contradicts"),
    from: { type: "claim", id: "clm_1" },
    to: { type: "claim", id: "clm_2" },
  };

  const result = explainConnection(
    [derived, reference, contradiction],
    { type: "fragment", id: "frg_1" },
    { type: "claim", id: "clm_2" },
    4,
  );
  assert.equal(result.found, false);

  assert.deepEqual(CONNECTIVITY_RELATIONS, [
    "derived_from",
    "references",
    "supports",
    "outcome_of",
  ]);
  assert.deepEqual(SEMANTIC_RELATIONS, [
    "contradicts",
    "supersedes",
    "duplicates",
    "collided_with",
  ]);
  for (const relation of CONNECTIVITY_RELATIONS) {
    assert.equal(SEMANTIC_RELATIONS.includes(relation), false, relation);
  }
});

test("stableEdgeId encoding is unambiguous for ids that contain the separator", () => {
  const first = stableEdgeId(
    "local",
    { type: "fragment", id: "b|idea:c" },
    { type: "claim", id: "d" },
    "references",
  );
  const second = stableEdgeId(
    "local",
    { type: "fragment", id: "b" },
    { type: "idea", id: "c|claim:d" },
    "references",
  );
  assert.notEqual(first, second, "a shared separator must not collide two ids");
});

test("the store keeps the first created_at when an edge is re-upserted", () => {
  // covered by the store test; this pins the contract on the edge shape only
  const idea: Idea = {
    id: "idea_00000002",
    version: 1,
    fragment_ids: ["frg_00000002"],
    title: "t",
    one_liner: "o",
    status: "developed",
    hypotheses: [],
    assumptions: [],
    claims: [],
    schema_version: "1.0.0",
  };
  const first = developEdges({ idea, fragmentId: "frg_00000002", now: NOW });
  const second = developEdges({
    idea,
    fragmentId: "frg_00000002",
    now: "2026-11-30T00:00:00.000Z",
  });
  assert.equal(first[0]?.id, second[0]?.id);
  assert.notEqual(first[0]?.created_at, second[0]?.created_at);
});
