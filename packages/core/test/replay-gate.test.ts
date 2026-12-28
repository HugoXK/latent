import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

import {
  createReplayGatePredictor,
  runReplayCase,
  type Claim,
  type Idea,
  type ReplayCase,
} from "../src/index.js";
import { TemplateReconstructor } from "../../adapters/src/index.js";
import { igem } from "../../vertical-igem/src/index.js";

const replay = JSON.parse(
  readFileSync(
    fileURLToPath(
      new URL(
        "../../../data/replay/fixtures/valid/igem-illustrative-001.json",
        import.meta.url,
      ),
    ),
    "utf8",
  ),
) as ReplayCase;

const idea: Idea = {
  id: "idea_replay_gate_test",
  version: 1,
  title: replay.metadata.title,
  one_liner: "",
  status: "developed",
  hypotheses: [],
  assumptions: [],
  claims: [],
};

const claims: Claim[] = [];

function clone<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

test("the predictor answers every gate in the vertical and is deterministic", async () => {
  const predictor = createReplayGatePredictor(igem);
  const first = await predictor.predict({ case: replay, idea, claims });
  const second = await predictor.predict({ case: replay, idea, claims });

  assert.deepEqual(Object.keys(first).sort(), igem.gates.map((gate) => gate.key).sort());
  assert.deepEqual(second, first);
  for (const verdict of Object.values(first)) {
    assert.ok(["pass", "fail", "unknown"].includes(verdict));
  }
});

test("the gate axis is stable across two clocks", async () => {
  const predictor = createReplayGatePredictor(igem);
  const first = await runReplayCase({
    case: replay,
    vertical: igem,
    reconstructor: new TemplateReconstructor(),
    gatePredictor: predictor,
    now: "2026-01-01T00:00:00Z",
  });
  const second = await runReplayCase({
    case: replay,
    vertical: igem,
    reconstructor: new TemplateReconstructor(),
    gatePredictor: predictor,
    now: "2026-12-28T00:00:00Z",
  });
  assert.deepEqual(second.gate, first.gate);
  assert.equal(first.gate.available, true);
  assert.ok(first.gate.compared > 0);
});

test("a gate the vertical adds later has an unknown fallback", async () => {
  const vertical = {
    ...igem,
    gates: [
      ...igem.gates,
      { ...igem.gates[0]!, key: "custom_gate", name: "custom gate" },
    ],
  };
  const predictions = await createReplayGatePredictor(vertical).predict({
    case: replay,
    idea,
    claims,
  });
  assert.equal(predictions.custom_gate, "unknown");
});

test("a redrawn gate definition falls back to unknown", async () => {
  const vertical = {
    ...igem,
    gates: igem.gates.map((gate) =>
      gate.key === "readout"
        ? {
            ...gate,
            criteria: "Unrelated criteria.",
            falsifier: "Unrelated falsifier.",
          }
        : gate,
    ),
  };
  const drifted = await createReplayGatePredictor(vertical).predict({
    case: replay,
    idea,
    claims,
  });
  assert.equal(drifted.readout, "unknown");
  const original = await createReplayGatePredictor(igem).predict({
    case: replay,
    idea,
    claims,
  });
  assert.equal(original.readout, "pass");
});

test("withheld labels, candidates, outcome and metadata do not move predictions", async () => {
  const predictor = createReplayGatePredictor(igem);
  const clean = await predictor.predict({ case: replay, idea, claims });

  const mutated = clone(replay);
  mutated.metadata.title = "LEAKED TITLE";
  mutated.gate_labels = mutated.gate_labels.map((label) => ({
    ...label,
    expected: label.expected === "pass" ? "fail" : "pass",
    rationale: "LEAKED RATIONALE",
    source: "LEAKED SOURCE",
  }));
  mutated.expected_candidates = mutated.expected_candidates.map((candidate) => ({
    ...candidate,
    statement: "LEAKED CANDIDATE",
  }));
  mutated.outcome.seed_title = "LEAKED OUTCOME";
  mutated.outcome.seed_doi = "10.0000/leak";
  mutated.outcome.evidence = ["LEAKED EVIDENCE"];
  mutated.outcome.notes = "LEAKED NOTES";

  // The proxy throws if the predictor touches a withheld field at all, which is
  // stronger than checking that the answers happen to agree.
  const forbidden = new Set([
    "metadata",
    "gate_labels",
    "expected_candidates",
    "outcome",
  ]);
  const leaked = new Proxy(mutated, {
    get(target, property, receiver) {
      if (typeof property === "string" && forbidden.has(property)) {
        throw new Error(`predictor read withheld field: ${property}`);
      }
      return Reflect.get(target, property, receiver);
    },
  });
  const after = await predictor.predict({ case: leaked, idea, claims });
  assert.deepEqual(after, clean);
});

test("assumptions are not evidence", async () => {
  const predictor = createReplayGatePredictor(igem);
  const clean = await predictor.predict({ case: replay, idea, claims });
  const withAssumption = await predictor.predict({
    case: replay,
    idea: {
      ...idea,
      assumptions: [
        {
          id: "a1",
          statement: "Two DBTL loops close within the season, with a two-fold advantage.",
          status: "confirmed",
          risk: "low",
        },
      ],
    },
    claims,
  });
  assert.deepEqual(withAssumption, clean);
});

test("missing required constraints give unknown instead of a guess", async () => {
  const predictor = createReplayGatePredictor(igem);

  const noReaders = clone(replay);
  delete noReaders.constraints.variables["lab.readers"];
  assert.equal(
    (await predictor.predict({ case: noReaders, idea, claims })).readout,
    "unknown",
  );

  const noBsl = clone(replay);
  delete noBsl.constraints.variables["lab.bsl"];
  assert.equal(
    (await predictor.predict({ case: noBsl, idea, claims })).bsl,
    "unknown",
  );

  const noWho = clone(replay);
  delete noWho.constraints.variables["problem.who"];
  assert.equal(
    (await predictor.predict({ case: noWho, idea, claims })).stakeholder,
    "unknown",
  );

  const withWho = clone(replay);
  withWho.constraints.variables["problem.who"] = {
    value: "environmental regulator",
    confidence: 1,
    source: "user",
  };
  assert.equal(
    (await predictor.predict({ case: withWho, idea, claims })).stakeholder,
    "pass",
  );
});

test("an explicit no-readout fragment fails the readout gate", async () => {
  const predictor = createReplayGatePredictor(igem);
  const noReadout = clone(replay);
  noReadout.fragment.content = "No readout is available.";
  noReadout.prior_art = [];
  const result = await predictor.predict({
    case: noReadout,
    idea: { ...idea, title: "A candidate", one_liner: "", hypotheses: [] },
    claims: [],
  });
  assert.equal(result.readout, "fail");
});

test("a 2× advantage matches the pack criteria", async () => {
  const predictor = createReplayGatePredictor(igem);
  const multiplied = clone(replay);
  multiplied.fragment.content =
    "Our design gives a 2× improvement over the incumbent.";
  multiplied.prior_art = [];
  const result = await predictor.predict({
    case: multiplied,
    idea: { ...idea, title: "A candidate", one_liner: "", hypotheses: [] },
    claims: [],
  });
  assert.equal(result.advantage, "pass");
});

test("a registry caveat about the readout stays unknown, not fail", async () => {
  const predictor = createReplayGatePredictor(igem);
  const registry = clone(replay);
  registry.fragment.content =
    "A device for arsenic in water: the registry files the device in 2009, not its readout.";
  registry.prior_art = [];
  const result = await predictor.predict({
    case: registry,
    idea: { ...idea, title: "A candidate", one_liner: "", hypotheses: [] },
    claims: [],
  });
  assert.equal(result.readout, "unknown");
});
