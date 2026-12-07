import test from "node:test";
import assert from "node:assert/strict";
import {
  DEFAULT_DIVERSITY_FLOOR,
  DiversityError,
  compileBrief,
  diversityFloor,
  hypothesisVariants,
  setDiversity,
  variantDistance,
} from "../src/index.js";
import type { Claim, Gate, Hypothesis, Idea } from "../src/index.js";

function hypothesis(statement: string, variant: Hypothesis["variant"]): Hypothesis {
  return {
    id: `hyp_${variant}`,
    variant,
    statement,
    confidence: 0.4,
    confidence_basis: "B",
    claim_ids: [],
  };
}

function idea(hypotheses: Hypothesis[]): Idea {
  return {
    id: "idea_div00001",
    version: 1,
    title: "diversity fixture",
    one_liner: "A set of variants for the diversity gate.",
    status: "viable",
    hypotheses,
    assumptions: [
      { id: "asm_1", statement: "readout", status: "confirmed", risk: "high" },
    ],
    claims: ["clm_1"],
    open_questions: [],
  };
}

const claim: Claim = {
  id: "clm_1",
  text: "A colorimetric readout separates from background.",
  status: "inferred",
  confidence: 0.7,
  confidence_basis: "A",
  sources: [],
  schema_version: "1.0.0",
};

const gates = (): Gate[] => [
  {
    id: "gat_1",
    idea_id: "idea_div00001",
    name: "readout",
    status: "pass",
    criteria: "a measurable readout",
    falsifier: "no dose response",
    controls: [],
    evidence: [],
    fallback: "reduce_scope",
    hard: true,
    decided_by: "human",
    reason: "a plate reader exists",
    decided_at: "2026-12-01T00:00:00Z",
    schema_version: "1.0.0",
  },
];

const compile = (hypotheses: Hypothesis[], diversityFloorValue?: number) =>
  compileBrief({
    idea: idea(hypotheses),
    claims: [claim],
    gates: gates(),
    ...(diversityFloorValue === undefined ? {} : { diversityFloor: diversityFloorValue }),
  });

test("the distance is 0 for the same text, 1 for no shared content, and symmetric", () => {
  const a = { statement: "Use a whole-cell reporter for soil lead detection." };
  const b = { statement: "Print a paper-strip thermosensor for water testing." };
  assert.equal(variantDistance(a, a), 0);
  assert.equal(variantDistance(a, b), 1);
  assert.equal(variantDistance(a, b), variantDistance(b, a));
  assert.ok(variantDistance(a, b) >= 0 && variantDistance(a, b) <= 1);
});

test("the distance grows monotonically over four fixed pairs", () => {
  const base = "Use a characterised whole-cell reporter for soil lead detection.";
  const others = [
    base,
    "Use a whole-cell reporter for soil lead detection in the field.",
    "Use a cell-free paper strip for water testing.",
    "Print an RNA thermosensor on paper for water testing.",
  ];
  const values = others.map((other) =>
    variantDistance({ statement: base }, { statement: other }),
  );
  for (let i = 1; i < values.length; i += 1) {
    assert.ok(values[i]! > values[i - 1]!, `pair ${i} should be farther: ${values.join(", ")}`);
  }
});

test("structural fields pull two identical sentences apart", () => {
  const text = "Move the thermosensor into a paper strip.";
  assert.equal(variantDistance({ statement: text }, { statement: text }), 0);
  const structural = variantDistance(
    { statement: text, mechanism: "RNA thermosensor", interface: "paper strip" },
    { statement: text, mechanism: "colorimetric assay", interface: "lateral flow" },
  );
  assert.ok(structural > 0 && structural < 1, `structural distance ${structural}`);
});

test("the structural term divides by the fields both sides carry (#444 F1)", () => {
  const text = "Move the thermosensor into a paper strip.";
  // Identical statements that share a single structural field and agree on it:
  // the structural term is fully satisfied, so the pair is a duplicate.
  const agreeing = variantDistance(
    { statement: text, mechanism: "RNA thermosensor" },
    { statement: text, mechanism: "RNA thermosensor" },
  );
  assert.equal(agreeing, 0);
  // A disagreement on that one shared field still leaves the pair above the
  // floor: a real mechanism change must never be refused.
  const disagreeing = variantDistance(
    { statement: text, mechanism: "RNA thermosensor" },
    { statement: text, mechanism: "colorimetric assay" },
  );
  assert.equal(disagreeing, 0.4);
  assert.ok(disagreeing > DEFAULT_DIVERSITY_FLOOR);
});

test("three near-copy variants fail the floor and refuse to compile", () => {
  const nearCopies = [
    hypothesis("Use a whole-cell reporter for soil lead detection.", "conservative"),
    hypothesis("Use a whole cell reporter to detect lead in soil.", "ambitious"),
    hypothesis("Measure soil lead with a whole-cell bioreporter.", "cross_domain"),
  ];
  assert.equal(setDiversity(hypothesisVariants(nearCopies)), 0.22619047619047616);
  assert.ok(setDiversity(hypothesisVariants(nearCopies)) < DEFAULT_DIVERSITY_FLOOR);
  assert.throws(
    () => compile(nearCopies),
    (error: unknown) =>
      error instanceof DiversityError && error.code === "DIVERSITY_TOO_LOW",
  );
});

test("the measured paraphrase trio is accepted: different mechanisms, same outcome", () => {
  // These are three phrasings of one answer from review 6204490942. They share
  // only `soil` and `lead`; the actions and mechanisms are replaced, so the
  // lexical gate scores them far above the floor. That is deliberate: the gate
  // refuses near-copies, not semantic paraphrases (ADR 0060), and two different
  // mechanisms aimed at the same outcome are exactly what a brief should offer.
  const paraphrases = [
    hypothesis("Detect lead in soil with a whole-cell reporter.", "conservative"),
    hypothesis(
      "Sense soil lead contamination using a bacterial biosensor.",
      "ambitious",
    ),
    hypothesis(
      "Report soil lead levels via an engineered microbial strain.",
      "cross_domain",
    ),
  ];
  assert.equal(variantDistance(paraphrases[0]!, paraphrases[1]!), 0.7333333333333334);
  assert.equal(variantDistance(paraphrases[0]!, paraphrases[2]!), 0.7424242424242424);
  assert.equal(variantDistance(paraphrases[1]!, paraphrases[2]!), 0.7424242424242424);
  const score = setDiversity(hypothesisVariants(paraphrases));
  assert.equal(score, 0.7333333333333334);
  assert.ok(score > DEFAULT_DIVERSITY_FLOOR);
  const brief = compile(paraphrases);
  assert.equal(brief.diversity?.score, 0.7333333333333334);
  assert.equal(brief.diversity?.floor, DEFAULT_DIVERSITY_FLOOR);
  assert.equal(brief.diversity?.pass, true);
});

test("a one-word-swap near-copy trio is refused as too alike", () => {
  const nearCopies = [
    hypothesis("Use a whole-cell reporter for soil lead detection.", "conservative"),
    hypothesis("Use a whole-cell reporter for water lead detection.", "ambitious"),
    hypothesis("Use a whole-cell reporter for blood lead detection.", "cross_domain"),
  ];
  const score = setDiversity(hypothesisVariants(nearCopies));
  assert.equal(score, 0.22619047619047616);
  assert.ok(score < DEFAULT_DIVERSITY_FLOOR);
  assert.throws(
    () => compile(nearCopies),
    (error: unknown) =>
      error instanceof DiversityError && error.code === "DIVERSITY_TOO_LOW",
  );
});

test("the same statement with punctuation and word-order changes is refused", () => {
  const restatement = [
    hypothesis("Use a whole-cell reporter for soil lead detection.", "conservative"),
    hypothesis("For soil lead detection, use a whole cell reporter.", "ambitious"),
  ];
  assert.equal(
    variantDistance(
      { statement: "Use a whole-cell reporter for soil lead detection." },
      { statement: "For soil lead detection, use a whole cell reporter." },
    ),
    0,
  );
  assert.throws(
    () => compile(restatement),
    (error: unknown) =>
      error instanceof DiversityError && error.code === "DUPLICATE_VARIANTS",
  );
});

test("a below-floor brief produces no brief at all", () => {
  const pair = [
    hypothesis("Use a whole-cell reporter for soil lead detection.", "conservative"),
    hypothesis("Use a whole cell reporter to detect lead in soil.", "ambitious"),
  ];
  let produced: unknown = null;
  assert.throws(
    () => {
      produced = compile(pair);
    },
    (error: unknown) => error instanceof DiversityError && error.code === "DIVERSITY_TOO_LOW",
  );
  assert.equal(produced, null, "no brief may be returned when the gate fails");
});

test("terse statements with no content tokens are compared as text", () => {
  // Every token here is short (`ai`, `ml`) or a stop word (`use`), so the token
  // sets are both empty. Equal empty sets must not turn two different
  // statements into DUPLICATE_VARIANTS.
  const ai = { statement: "Use AI" };
  const ml = { statement: "Use ML" };
  assert.equal(variantDistance(ai, ml), 1);
  assert.equal(variantDistance(ai, ai), 0);
  assert.doesNotThrow(() =>
    compile([
      hypothesis("Use AI", "conservative"),
      hypothesis("Use ML", "ambitious"),
    ]),
  );
  assert.throws(
    () =>
      compile([
        hypothesis("Use AI", "conservative"),
        hypothesis("Use AI", "ambitious"),
      ]),
    (error: unknown) =>
      error instanceof DiversityError && error.code === "DUPLICATE_VARIANTS",
  );
});

test("duplicate variants are their own defect", () => {
  const duplicate = (["conservative", "ambitious", "cross_domain"] as const).map((variant) =>
    hypothesis("Use a whole-cell reporter for soil lead detection.", variant),
  );
  assert.throws(
    () => compile(duplicate),
    (error: unknown) =>
      error instanceof DiversityError && error.code === "DUPLICATE_VARIANTS",
  );
});

test("a diverse brief carries its score, floor and pass bit", () => {
  const diverse = [
    hypothesis("Use a characterised whole-cell reporter for soil lead.", "conservative"),
    hypothesis("Print a cell-free paper strip for water testing.", "ambitious"),
    hypothesis("Borrow a lateral-flow readout from diagnostics.", "cross_domain"),
  ];
  const brief = compile(diverse);
  assert.equal(brief.diversity?.pass, true);
  assert.equal(brief.diversity?.floor, DEFAULT_DIVERSITY_FLOOR);
  assert.equal(brief.diversity?.score, setDiversity(hypothesisVariants(diverse)));
});

test("an empty or single-variant set is not a diversity failure", () => {
  assert.equal(setDiversity([]), 1);
  const one = [hypothesis("Use a whole-cell reporter.", "conservative")];
  assert.equal(setDiversity(hypothesisVariants(one)), 1);
  assert.equal(compile(one).diversity?.pass, true);
});

test("the floor is inclusive, configurable, and a typo falls back to the default", () => {
  assert.equal(diversityFloor({}), DEFAULT_DIVERSITY_FLOOR);
  assert.equal(diversityFloor({ LATENT_DIVERSITY_FLOOR: "0.5" }), 0.5);
  // "0" is the deliberate off switch; it is not a typo and must not fall back.
  assert.equal(diversityFloor({ LATENT_DIVERSITY_FLOOR: "0" }), 0);
  assert.equal(diversityFloor({ LATENT_DIVERSITY_FLOOR: "not a number" }), DEFAULT_DIVERSITY_FLOOR);
  assert.equal(diversityFloor({ LATENT_DIVERSITY_FLOOR: "2" }), DEFAULT_DIVERSITY_FLOOR);

  const pair = [
    hypothesis("Use a characterised whole-cell reporter for soil lead.", "conservative"),
    hypothesis("Print a cell-free paper strip for water testing.", "ambitious"),
  ];
  const score = setDiversity(hypothesisVariants(pair));
  assert.equal(compile(pair, score).diversity?.pass, true);
  assert.throws(
    () => compile(pair, Math.min(1, score + 0.0001)),
    (error: unknown) => error instanceof DiversityError && error.code === "DIVERSITY_TOO_LOW",
  );
});
