import test from "node:test";
import assert from "node:assert/strict";
import { NoveltyGraph, collisionReport } from "../src/index.js";
import type { CandidateMechanism } from "../src/index.js";

/**
 * Unknown is not equality (#177 AC1): a field neither side states is not
 * evidence the two tuples agree, and a field only one side states must never
 * turn a complete candidate into a blocked one.
 */

function graphWith(properties: Record<string, unknown>): NoveltyGraph {
  const graph = new NoveltyGraph();
  graph.addProject("pa_arsenic", "Arsenic sensor", properties);
  return graph;
}

const complete: CandidateMechanism = {
  mechanism: "arsenic-responsive repressor",
  interface: "whole-cell fluorescence",
  host: "Bacillus subtilis",
  readout: "colorimetric",
  substrate: "arsenite",
};

test("a missing host does not block a complete candidate", () => {
  const report = collisionReport(
    complete,
    graphWith({
      mechanism: "arsenic-responsive repressor",
      interface: "whole-cell fluorescence",
      readout: "colorimetric",
      substrate: "arsenite",
    }),
  );
  assert.notEqual(report.verdict, "blocked");
  assert.equal(report.mechanism_collisions, 0);
  assert.equal(report.interface_whitespace, 1);
  const hit = report.hits[0];
  assert.equal(hit?.kind, "interface");
  assert.equal(hit?.blocks, false);
  assert.ok(hit?.matched_axes.includes("mechanism"));
  assert.ok(!hit?.matched_axes.includes("host"));
});

test("a substrate stated on one side only does not weaken a block", () => {
  const candidate: CandidateMechanism = {
    mechanism: "arsenic-responsive repressor",
    interface: "whole-cell fluorescence",
    host: "E. coli",
    readout: "fluorescence",
    substrate: "arsenite",
  };
  const report = collisionReport(
    candidate,
    graphWith({
      mechanism: "arsenic-responsive repressor",
      interface: "whole-cell fluorescence",
      host: "E. coli",
      readout: "fluorescence",
    }),
  );
  // AC4: substrate is optional, so a candidate that states one is not a
  // weaker match than a candidate that omits it.
  assert.equal(report.verdict, "blocked");
  assert.equal(report.mechanism_collisions, 1);
  assert.equal(report.hits[0]?.kind, "mechanism");
  assert.equal(report.hits[0]?.blocks, true);
  assert.match(report.hits[0]?.note ?? "", /substrate is stated on one side only/);
  assert.ok(!report.hits[0]?.matched_axes.includes("substrate"));
});

test("substrate absent on both sides is optional, not unknown", () => {
  const candidate: CandidateMechanism = {
    mechanism: "arsenic-responsive repressor",
    interface: "whole-cell fluorescence",
    host: "E. coli",
    readout: "fluorescence",
  };
  const report = collisionReport(
    candidate,
    graphWith({
      mechanism: "arsenic-responsive repressor",
      interface: "whole-cell fluorescence",
      host: "E. coli",
      readout: "fluorescence",
    }),
  );
  assert.equal(report.verdict, "blocked");
  assert.equal(report.mechanism_collisions, 1);
});

test("a fully stated identical tuple still blocks", () => {
  const report = collisionReport(
    complete,
    graphWith({
      mechanism: "arsenic-responsive repressor",
      interface: "whole-cell fluorescence",
      host: "Bacillus subtilis",
      readout: "colorimetric",
      substrate: "arsenite",
    }),
  );
  assert.equal(report.verdict, "blocked");
  assert.equal(report.mechanism_collisions, 1);
  assert.equal(report.hits[0]?.blocks, true);
});

test("a prior without a mechanism is unknown and is skipped", () => {
  const report = collisionReport(
    { ...complete, mechanism: "arsenic-responsive repressor" },
    graphWith({ host: "Bacillus subtilis" }),
  );
  assert.equal(report.hits.length, 0);
  assert.equal(report.verdict, "novel");
});

test("a stated difference is a real difference, not unknown", () => {
  const report = collisionReport(
    { ...complete, host: "Bacillus subtilis" },
    graphWith({
      mechanism: "arsenic-responsive repressor",
      interface: "whole-cell fluorescence",
      host: "E. coli",
      readout: "colorimetric",
      substrate: "arsenite",
    }),
  );
  assert.equal(report.verdict, "interface");
  assert.ok(report.hits[0]?.matched_axes.includes("mechanism"));
  assert.ok(!report.hits[0]?.matched_axes.includes("host"));
  assert.equal(report.hits[0]?.blocks, false);
});
