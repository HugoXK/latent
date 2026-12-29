import test from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  checkCollisionLabels,
  collisionMetrics,
  type CandidateCollisionReport,
  type CollisionLabel,
  type LabelledCollisions,
} from "../src/index.js";

/**
 * Collision metrics baseline (#193).
 *
 * The labels are ground truth; the reports are what the engine said. A pair the
 * engine never looked at is `unchecked`, and it must never enter the checked
 * denominator: "not examined" is not "examined and found distinct".
 */

const root = fileURLToPath(new URL("../../..", import.meta.url));

/** The four labels #760 reconciled: the prior states a different mechanism. */
const distinctAmbitiousLabels = [
  {
    caseId: "replay_igem-illustrative-001",
    candidate: "cand_ambitious",
    priorId: "pa_paper-strip",
    candidateMechanism: "arsenic-responsive repressor",
    priorMechanism: "colorimetric paper strip",
    candidateInterface: "soil bacterium, field colorimetric readout",
    priorInterface: "water sample, naked eye",
  },
  {
    caseId: "replay_igem-illustrative-002",
    candidate: "cand_002-ambitious",
    priorId: "pa_002-prior-2",
    candidateMechanism: "RNA thermosensor",
    priorMechanism: "cell-free paper strip",
    candidateInterface: "paper strip",
    priorInterface: "colorimetric water sample",
  },
  {
    caseId: "replay_igem-illustrative-003",
    candidate: "cand_003-ambitious",
    priorId: "pa_003-prior-2",
    candidateMechanism: "modular plasmid toolkit",
    priorMechanism: "selection marker",
    candidateInterface: "antibiotic-free maintenance",
    priorInterface: "plasmid maintenance",
  },
  {
    caseId: "replay_igem-illustrative-004",
    candidate: "cand_004-ambitious",
    priorId: "pa_004-prior-2",
    candidateMechanism: "microbial consortium",
    priorMechanism: "methane oxidation",
    candidateInterface: "landfill cover soil",
    priorInterface: "landfill cover soil",
  },
] as const;

function labelled(
  caseId: string,
  candidate: string,
  prior_id: string,
  label: "collision" | "distinct",
  kind: "mechanism" | "interface" | "sequence" = "mechanism",
): CollisionLabel {
  return {
    case: caseId,
    candidate,
    prior_id,
    label,
    kind,
    evidence: `${caseId}:prior_art=${prior_id}`,
  };
}

function hit(prior_id: string, matched = true) {
  return {
    kind: "interface" as const,
    prior_id,
    prior_label: prior_id,
    severity: "medium" as const,
    note: "fixture hit",
    matched,
    blocks: false,
    matched_axes: ["mechanism"],
    evidence: { prior_id, span: `fixture:${prior_id}` },
  };
}

test("recall matches the labelled set", () => {
  const labels: CollisionLabel[] = [
    labelled("case", "c1", "p1", "collision"),
    labelled("case", "c1", "p2", "distinct"),
    labelled("case", "c1", "p3", "collision"),
    labelled("case", "c1", "p4", "distinct"),
    labelled("case", "c2", "p1", "collision"),
    labelled("case", "c2", "p2", "distinct"),
  ];
  const reports: CandidateCollisionReport[] = [
    {
      candidate: "c1",
      // p1: true positive, p3: hit but not matched (miss), p4: false positive.
      hits: [hit("p1"), hit("p3", false), hit("p4")],
    },
    // c2 was never examined.
  ];

  const metrics = collisionMetrics(labels, reports);

  assert.equal(metrics.labelled, 6);
  assert.equal(metrics.n, 4);
  assert.equal(metrics.recall, 0.5);
  assert.equal(metrics.false_positive_rate, 0.5);
  assert.equal(metrics.unchecked_share, 0.333);
  assert.deepEqual(metrics.ci.recall, [0.095, 0.905]);
  assert.deepEqual(metrics.ci.fpr, [0.095, 0.905]);
  assert.deepEqual(
    metrics.misclassified.map((m) => [m.candidate, m.prior_id, m.expected, m.actual]),
    [
      ["c1", "p3", "collision", "distinct"],
      ["c1", "p4", "distinct", "collision"],
    ],
  );
  assert.equal(metrics.misclassified[0]?.evidence, "case:prior_art=p3");
});

test("a not_checked prior never enters the checked denominator", () => {
  const labels: CollisionLabel[] = [
    labelled("case", "c1", "p1", "collision"),
    labelled("case", "c1", "p2", "distinct"),
    labelled("case", "c1", "p3", "collision"),
    labelled("case", "c1", "p4", "distinct"),
  ];
  const reports: CandidateCollisionReport[] = [
    {
      candidate: "c1",
      hits: [hit("p1"), hit("p3", false)],
      // The adapter skipped p4: it was never looked at, so it cannot count as
      // a checked negative.
      unchecked_priors: ["p4"],
    },
  ];

  const metrics = collisionMetrics(labels, reports);

  assert.equal(metrics.n, 3);
  assert.equal(metrics.recall, 0.5);
  assert.equal(metrics.false_positive_rate, 0);
  assert.equal(metrics.unchecked_share, 0.25);
  assert.deepEqual(
    metrics.misclassified.map((m) => m.prior_id),
    ["p3"],
  );
});

test("an empty label set is a zero baseline, not an error", () => {
  const metrics = collisionMetrics([], []);

  assert.equal(metrics.labelled, 0);
  assert.equal(metrics.n, 0);
  assert.equal(metrics.recall, null);
  assert.equal(metrics.false_positive_rate, null);
  assert.deepEqual(metrics.ci, { recall: null, fpr: null });
  assert.equal(metrics.unchecked_share, 0);
  assert.deepEqual(metrics.misclassified, []);
});

test("all-unchecked labels report no recall rather than a perfect one", () => {
  const labels = [labelled("case", "c1", "p1", "collision")];
  const metrics = collisionMetrics(labels, [
    { candidate: "c1", hits: [], unchecked_priors: ["p1"] },
  ]);

  assert.equal(metrics.n, 0);
  assert.equal(metrics.recall, null);
  assert.equal(metrics.unchecked_share, 1);
  assert.deepEqual(metrics.misclassified, []);
});

test("a duplicate pair is refused instead of double-counted", () => {
  const labels = [
    labelled("case", "c1", "p1", "collision"),
    labelled("case", "c1", "p1", "distinct"),
  ];

  assert.throws(
    () => collisionMetrics(labels, [{ candidate: "c1", hits: [] }]),
    /duplicate label for c1\/p1/,
  );
});

test("sequence labels share the same denominator", () => {
  const labels = [labelled("case", "c1", "part1", "collision", "sequence")];
  const metrics = collisionMetrics(labels, [
    { candidate: "c1", hits: [hit("part1")] },
  ]);

  assert.equal(metrics.recall, 1);
  assert.equal(metrics.unchecked_share, 0);
});

test("the labelled set is traceable to the replay cases", () => {
  const casesDir = join(root, "data/replay/fixtures/valid");
  const cases = new Map<string, { prior_ids: string[]; candidates: string[] }>();
  for (const file of readdirSync(casesDir).filter((name) => name.endsWith(".json"))) {
    const parsed = JSON.parse(readFileSync(join(casesDir, file), "utf8")) as {
      metadata: { id: string };
      prior_art: Array<{ id: string }>;
      expected_candidates: Array<{ id: string }>;
    };
    cases.set(parsed.metadata.id, {
      prior_ids: parsed.prior_art.map((prior) => prior.id),
      candidates: parsed.expected_candidates.map((candidate) => candidate.id),
    });
  }

  const labels = JSON.parse(
    readFileSync(join(root, "data/eval/collision-labels.json"), "utf8"),
  ) as LabelledCollisions;

  assert.deepEqual(checkCollisionLabels(labels, cases), []);
  assert.ok(labels.labels.length >= 30, `only ${labels.labels.length} labels`);
  assert.ok(
    new Set(labels.labels.map((entry) => entry.case)).size >= 4,
    "labels must come from at least four replay cases",
  );
  assert.ok(labels.labels.some((entry) => entry.label === "collision"));
  assert.ok(labels.labels.some((entry) => entry.label === "distinct"));
  assert.ok(
    labels.labels.some((entry) => entry.kind === "interface"),
    "an interface label is needed to measure interface-only misses",
  );
});

for (const pair of distinctAmbitiousLabels) {
  test(`${pair.candidate}/${pair.priorId} is distinct under #177`, () => {
    const labels = JSON.parse(
      readFileSync(join(root, "data/eval/collision-labels.json"), "utf8"),
    ) as LabelledCollisions;
    const entry = labels.labels.find(
      (candidate) =>
        candidate.case === pair.caseId &&
        candidate.candidate === pair.candidate &&
        candidate.prior_id === pair.priorId,
    );
    assert.ok(entry, `${pair.candidate}/${pair.priorId} is labelled`);
    assert.equal(
      entry.label,
      "distinct",
      `${pair.caseId}: prior mechanism ${pair.priorMechanism} differs from candidate mechanism ${pair.candidateMechanism}`,
    );
    assert.equal(entry.kind, "interface", "the pair keeps the axis it was judged on");
    for (const value of [
      pair.candidateMechanism,
      pair.priorMechanism,
      pair.candidateInterface,
      pair.priorInterface,
    ]) {
      assert.ok(
        entry.evidence.includes(value),
        `${pair.candidate}/${pair.priorId} evidence names ${JSON.stringify(value)}`,
      );
    }
  });
}

test("a non-array labels field is an issue, not a TypeError", () => {
  const malformed = { version: 1, labels: 7 } as unknown as LabelledCollisions;
  const issues = checkCollisionLabels(malformed, new Map());
  assert.ok(issues.length > 0, "a malformed document must be refused, not thrown");
});
