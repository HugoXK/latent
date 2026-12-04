import test from "node:test";
import assert from "node:assert/strict";
import {
  NoveltyGraph,
  collisionReport,
  normalizeSequence,
  parseBlastTabular,
} from "../src/index.js";
import type { CandidateMechanism } from "../src/index.js";

/** BLAST/sequence reach the collision report (#177 AC3). */

const BLAST_OUTPUT = [
  "q\tBBa_B0034\t99.5\t500\t500\t500\t0.0\t1000\tArsenic riboswitch",
  "q\tBBa_E0040\t70.0\t350\t500\t500\t1e-10\t400\tGFP",
  "",
].join("\n");

const candidate: CandidateMechanism = {
  mechanism: "arsenic-responsive repressor",
  interface: "whole-cell fluorescence",
  host: "Bacillus subtilis",
  readout: "colorimetric",
  sequence: " acgt acgt\nacgt ",
};

test("a sequence compares on letters only", () => {
  assert.equal(normalizeSequence(" acgt acgt\nacgt "), "ACGTACGTACGT");
  assert.equal(normalizeSequence("acgtacgtacgt"), "ACGTACGTACGT");
});

test("a high-confidence BLAST hit becomes a blocking sequence collision", () => {
  const report = collisionReport(candidate, new NoveltyGraph(), {
    sequenceHits: parseBlastTabular(BLAST_OUTPUT),
  });
  assert.equal(report.sequence_collisions, 1);
  assert.equal(report.verdict, "blocked");
  const hit = report.hits[0];
  assert.equal(hit?.kind, "sequence");
  assert.equal(hit?.prior_id, "BBa_B0034");
  assert.equal(hit?.blocks, true);
  assert.equal(hit?.matched, false, "a sequence hit is not a mechanism match");
  assert.equal(
    hit?.unverified,
    true,
    "a BLAST line carries nothing about the subject, so it is unverified",
  );
  assert.equal(
    hit?.evidence.snapshot_hash,
    undefined,
    "the candidate's own hash must never stand in as the prior's evidence",
  );
});

test("a weak BLAST hit is not a collision", () => {
  const report = collisionReport(candidate, new NoveltyGraph(), {
    sequenceHits: [
      {
        part_id: "BBa_E0040",
        identity: 0.7,
        coverage: 0.7,
        evalue: 1e-10,
        description: "GFP",
      },
    ],
  });
  assert.equal(report.sequence_collisions, 0);
  assert.equal(report.verdict, "novel");
});

test("a BLAST hit without a sequence is still reported, marked unverified", () => {
  const report = collisionReport(
    { ...candidate, sequence: undefined },
    new NoveltyGraph(),
    { sequenceHits: parseBlastTabular(BLAST_OUTPUT) },
  );
  assert.equal(report.sequence_collisions, 1);
  assert.equal(report.hits[0]?.unverified, true);
  assert.equal(report.hits[0]?.evidence.prior_id, "BBa_B0034");
});
