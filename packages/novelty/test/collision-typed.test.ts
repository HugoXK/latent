import test from "node:test";
import assert from "node:assert/strict";
import { NoveltyGraph, collisionReport } from "../src/index.js";
import type { CandidateMechanism, NoveltyNodeKind } from "../src/index.js";

/**
 * Every typed node kind is compared, not only `project` (#177 AC2), and every
 * hit names its evidence or says it has none (#177 AC6).
 */

const candidate: CandidateMechanism = {
  mechanism: "arsenic-responsive repressor",
  interface: "whole-cell fluorescence",
  host: "Bacillus subtilis",
  readout: "colorimetric",
  substrate: "arsenite",
};

function graphWithNode(kind: NoveltyNodeKind, label: string): NoveltyGraph {
  const graph = new NoveltyGraph();
  graph.addNode({ id: "pa_1", kind, label });
  return graph;
}

test("a mechanism node collides on the mechanism", () => {
  const report = collisionReport(
    candidate,
    graphWithNode("mechanism", "arsenic-responsive repressor"),
  );
  assert.equal(report.hits.length, 1);
  assert.equal(report.hits[0]?.matched, true);
  assert.equal(report.hits[0]?.blocks, false);
  assert.deepEqual(report.hits[0]?.matched_axes, ["mechanism"]);
});

test("a host node collides on the host", () => {
  const report = collisionReport(candidate, graphWithNode("host", "Bacillus subtilis"));
  assert.equal(report.hits.length, 1);
  assert.equal(report.hits[0]?.matched_axes[0], "host");
  assert.equal(report.hits[0]?.kind, "interface");
});

test("a readout node collides on the readout", () => {
  const report = collisionReport(candidate, graphWithNode("readout", "colorimetric"));
  assert.equal(report.hits.length, 1);
  assert.equal(report.hits[0]?.matched_axes[0], "readout");
});

test("a substrate node collides on the substrate", () => {
  const report = collisionReport(candidate, graphWithNode("substrate", "arsenite"));
  assert.equal(report.hits.length, 1);
  assert.equal(report.hits[0]?.matched_axes[0], "substrate");
});

test("a part node collides on the sequence hash", () => {
  const graph = new NoveltyGraph();
  graph.addNode({
    id: "part_1",
    kind: "part",
    label: "BBa_E0040",
    properties: { sequence_hash: "abc123" },
  });
  const report = collisionReport({ ...candidate, sequence_hash: "abc123" }, graph);
  assert.equal(report.sequence_collisions, 1);
  assert.equal(report.verdict, "blocked");
  assert.equal(report.hits[0]?.prior_id, "part_1");
});

test("a blast edge kind is accepted and requires both nodes", () => {
  const graph = new NoveltyGraph();
  graph.addProject("pa_1", "Prior");
  graph.addNode({ id: "part_1", kind: "part", label: "BBa_E0040" });
  graph.addEdge({ from: "pa_1", to: "part_1", kind: "blast" });
  assert.equal(graph.neighbors("pa_1", "blast").length, 1);
  assert.throws(() =>
    graph.addEdge({ from: "pa_1", to: "missing", kind: "blast" }),
  );
});

test("a hit with a snapshot hash is verified, one without is unverified", () => {
  const withEvidence = new NoveltyGraph();
  withEvidence.addProject("pa_1", "Arsenic sensor", {
    mechanism: "arsenic-responsive repressor",
    interface: "whole-cell fluorescence",
    host: "Bacillus subtilis",
    readout: "colorimetric",
    substrate: "arsenite",
    snapshot_hash: "snap-1",
    span: "fig. 2",
  });
  const verified = collisionReport(candidate, withEvidence);
  assert.deepEqual(verified.hits[0]?.evidence, {
    prior_id: "pa_1",
    snapshot_hash: "snap-1",
    span: "fig. 2",
  });
  assert.equal(verified.hits[0]?.unverified, undefined);

  const bare = new NoveltyGraph();
  bare.addProject("pa_2", "Arsenic sensor", {
    mechanism: "arsenic-responsive repressor",
    interface: "whole-cell fluorescence",
    host: "Bacillus subtilis",
    readout: "colorimetric",
    substrate: "arsenite",
  });
  const unverified = collisionReport(candidate, bare);
  assert.equal(unverified.hits[0]?.unverified, true);
  assert.equal(unverified.hits[0]?.evidence.prior_id, "pa_2");
});
