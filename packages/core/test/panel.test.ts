import test from "node:test";
import assert from "node:assert/strict";
import {
  buildPanelExport,
  parsePanelScoreLine,
  renderPanelCardsMarkdown,
  renderPanelMarkdown,
  summarizePanel,
  type PanelRunRecord,
} from "../src/panel.js";
import type { ReplayCase } from "../src/replay.js";

function replayCase(id: string, illustrative = false): ReplayCase {
  return {
    metadata: {
      id,
      title: `Hidden seed title for ${id}`,
      vertical: "igem",
      season: 2024,
      village: "Diagnostics",
      illustrative,
      temporal_cutoff: "2023-12-31",
      created_at: "2026-11-25T00:00:00Z",
      owner: "dev-lead",
      license: "CC-BY-4.0",
      url: "https://example.org/secret-source",
    },
    constraints: {
      version: 1,
      vertical: "igem",
      variables: {
        "lab.bsl": { value: 1, confidence: 1, source: "user", updated_at: "2026-11-20T00:00:00Z" },
        "success.metric": {
          value: "detection_limit",
          confidence: 1,
          source: "user",
          updated_at: "2026-11-20T00:00:00Z",
        },
      },
      unknowns: [],
      blocking_unknowns: [],
    },
    fragment: {
      id: `frg_${id}`,
      captured_at: "2026-11-20T00:00:00Z",
      kind: "text",
      content: `A low-cost paper strip for ${id}`,
      privacy: "private",
    },
    prior_art: [
      {
        id: "pa_one",
        title: "A prior strip",
        kind: "paper",
        year: 2020,
        url: "https://example.org/prior",
        published_at: "2020-01-01",
        mechanism: "colorimetric",
        interface: "paper",
        source_grade: "A",
      },
    ],
    expected_candidates: [
      {
        id: `cand_${id}_a`,
        statement: "Candidate A",
        variant: "conservative",
        mechanism: "m",
        interface: "i",
        host: "h",
        readout: "r",
        is_seed: true,
      },
      {
        id: `cand_${id}_b`,
        statement: "Candidate B",
        variant: "ambitious",
        mechanism: "m",
        interface: "i",
        host: "h",
        readout: "r",
        is_seed: false,
      },
    ],
    collisions: [],
    gate_labels: [{ gate: "gate_readout", expected: "pass", rationale: "hidden label" }],
    outcome: {
      hidden: true,
      seed_title: "The hidden seed",
      seed_doi: null,
      decision: "tested",
      evidence: [],
      notes: "hidden outcome",
    },
  } as ReplayCase;
}

test("an illustrative case is excluded and recorded, never carded", () => {
  const exported = buildPanelExport([replayCase("replay_a"), replayCase("replay_b", true)], {
    runId: "panel-test",
    seed: 7,
    suite: "data/replay/fixtures/valid",
    now: "2026-12-08T00:00:00.000Z",
  });
  assert.deepEqual(exported.run.cases.map((entry) => entry.case_id), ["replay_a"]);
  assert.deepEqual(exported.run.excluded, [{ case_id: "replay_b", reason: "illustrative" }]);
  assert.equal(exported.cards.length, 1);
});

test("a card carries no hidden fixture field", () => {
  const exported = buildPanelExport([replayCase("replay_a")], {
    runId: "panel-test",
    seed: 7,
    suite: "suite",
    now: "2026-12-08T00:00:00.000Z",
  });
  const serialized = JSON.stringify(exported.cards);
  for (const forbidden of [
    "gate_labels",
    "collisions",
    "outcome",
    "seed_title",
    "Hidden seed title",
    "hidden label",
    "hidden outcome",
    "dev-lead",
    "example.org",
    "illustrative",
  ]) {
    assert.equal(serialized.includes(forbidden), false, `${forbidden} leaked into a card`);
  }
  assert.deepEqual(exported.cards[0]?.constraints, [1, "detection_limit"]);
});

test("the same seed reproduces the order and the shuffle", () => {
  const cases = [replayCase("replay_a"), replayCase("replay_b"), replayCase("replay_c")];
  const first = buildPanelExport(cases, {
    runId: "panel-test",
    seed: 11,
    suite: "suite",
    now: "2026-12-08T00:00:00.000Z",
  });
  const second = buildPanelExport(cases, {
    runId: "panel-test",
    seed: 11,
    suite: "suite",
    now: "2026-12-08T00:00:00.000Z",
  });
  assert.deepEqual(first, second);
});

test("two matching first-pass decisions agree", () => {
  const exported = buildPanelExport([replayCase("replay_a"), replayCase("replay_b")], {
    runId: "panel-test",
    seed: 3,
    suite: "suite",
  });
  const lines = [
    score(exported.run, "replay_a", "r1", 4, "advance", "first experiment: strip assay"),
    score(exported.run, "replay_a", "r2", 4, "advance", "first experiment: strip assay"),
    score(exported.run, "replay_b", "r1", 3, "advance"),
    score(exported.run, "replay_b", "r2", 3, "advance"),
  ];
  const summary = summarizePanel(exported.run, lines);
  assert.equal(summary.cases, 2);
  assert.equal(summary.scored, 2);
  assert.equal(summary.agreement, 1);
  assert.equal(summary.disagreements.length, 0);
  assert.equal(summary.wilson.low > 0 && summary.wilson.high === 1, true);
});

test("a third reviewer resolves a decision disagreement, and the case stays in the denominator", () => {
  const exported = buildPanelExport([replayCase("replay_a"), replayCase("replay_b")], {
    runId: "panel-test",
    seed: 3,
    suite: "suite",
  });
  const lines = [
    score(exported.run, "replay_a", "r1", 4, "advance", "first experiment: strip assay"),
    score(exported.run, "replay_a", "r2", 1, "stop", "missing readout evidence"),
    score(exported.run, "replay_a", "r3", 2, "stop", "missing readout evidence", "third"),
    score(exported.run, "replay_b", "r1", 3, "advance"),
    score(exported.run, "replay_b", "r2", 3, "advance"),
  ];
  const summary = summarizePanel(exported.run, lines);
  assert.equal(summary.scored, 2);
  assert.equal(summary.agreement, 0.5);
  assert.equal(summary.arbitrated, 1);
  assert.equal(summary.disagreements.length, 1);
  assert.equal(summary.disagreements[0]?.final, "stop");
  assert.equal(summary.disagreements[0]?.resolved_by, "third_reviewer");
});

test("a two-level difference is a disagreement even when the decision matches", () => {
  const exported = buildPanelExport([replayCase("replay_a")], {
    runId: "panel-test",
    seed: 3,
    suite: "suite",
  });
  const summary = summarizePanel(exported.run, [
    score(exported.run, "replay_a", "r1", 5, "advance", "first experiment: strip assay"),
    score(exported.run, "replay_a", "r2", 3, "advance"),
  ]);
  assert.equal(summary.disagreements.length, 1);
  assert.equal(summary.disagreements[0]?.final, "stop");
  assert.equal(summary.disagreements[0]?.unresolved_reason, "never_arbitrated");
  assert.match(summary.disagreements[0]?.open_question ?? "", /^case replay_a: advance \(level 5\) vs advance \(level 3\)/);
  assert.equal(summary.unresolved, 1);
});

test("an unresolved case records stop, and 'never arbitrated' differs from 'the third disagreed'", () => {
  const exported = buildPanelExport([replayCase("replay_a"), replayCase("replay_b")], {
    runId: "panel-test",
    seed: 3,
    suite: "suite",
  });
  // replay_a: two first-pass decisions split, no third reviewer.
  // replay_b: the same split plus a third reviewer who agrees with neither side.
  const lines = [
    score(exported.run, "replay_a", "r1", 4, "advance", "first experiment: strip assay"),
    score(exported.run, "replay_a", "r2", 1, "stop", "missing readout evidence"),
    score(exported.run, "replay_b", "r1", 5, "advance", "first experiment: strip assay"),
    score(exported.run, "replay_b", "r2", 3, "advance", "readout is qualitative only"),
    score(exported.run, "replay_b", "r3", 1, "stop", "no plate-reader source for the readout", "third"),
  ];
  const summary = summarizePanel(exported.run, lines);
  assert.equal(summary.unresolved, 2);
  const byCase = new Map(summary.disagreements.map((entry) => [entry.case_id, entry]));
  const neverArbitrated = byCase.get("replay_a");
  const thirdDisagreed = byCase.get("replay_b");
  assert.equal(neverArbitrated?.final, "stop");
  assert.equal(neverArbitrated?.resolved_by, null);
  assert.equal(neverArbitrated?.unresolved_reason, "never_arbitrated");
  assert.match(neverArbitrated?.open_question ?? "", /^case replay_a: advance \(level 4\) vs stop \(level 1\)/);
  assert.equal(thirdDisagreed?.final, "stop");
  assert.equal(thirdDisagreed?.resolved_by, null);
  assert.equal(thirdDisagreed?.unresolved_reason, "third_disagreed");
  assert.equal(thirdDisagreed?.third?.reviewer, "r3");
  assert.match(thirdDisagreed?.open_question ?? "", /^case replay_b: advance \(level 5\) vs advance \(level 3\)/);
  assert.notEqual(neverArbitrated?.unresolved_reason, thirdDisagreed?.unresolved_reason);
});

test("markdown names the open question on an unresolved case", () => {
  const exported = buildPanelExport([replayCase("replay_a")], {
    runId: "panel-test",
    seed: 3,
    suite: "suite",
  });
  const summary = summarizePanel(exported.run, [
    score(exported.run, "replay_a", "r1", 5, "advance", "first experiment: strip assay"),
    score(exported.run, "replay_a", "r2", 3, "advance", "readout is qualitative only"),
    score(exported.run, "replay_a", "r3", 1, "stop", "no plate-reader source for the readout", "third"),
  ]);
  const markdown = renderPanelMarkdown(summary);
  assert.match(markdown, /- final: stop \(unresolved: third_disagreed\)/);
  assert.match(markdown, /- open question: case replay_a: advance \(level 5\) vs advance \(level 3\)/);
});

test("a malformed line is refused with a typed code", () => {
  const exported = buildPanelExport([replayCase("replay_a")], {
    runId: "panel-test",
    seed: 3,
    suite: "suite",
  });
  const run = exported.run;
  assert.throws(
    () => parsePanelScoreLine({ ...line(run, "replay_a", "r1", 4, "advance"), rationale: "" }, run),
    (error: unknown) => (error as { code?: string }).code === "PANEL_RATIONALE_REQUIRED",
  );
  assert.throws(
    () => parsePanelScoreLine({ ...line(run, "replay_a", "r1", 4, "advance"), decision: "stop" }, run),
    (error: unknown) => (error as { code?: string }).code === "PANEL_DECISION_MISMATCH",
  );
  assert.throws(
    () => parsePanelScoreLine({ ...line(run, "replay_a", "r1", 4, "advance"), case_id: "nope" }, run),
    (error: unknown) => (error as { code?: string }).code === "PANEL_CASE_UNKNOWN",
  );
  assert.throws(
    () => parsePanelScoreLine({ ...line(run, "replay_a", "r1", 4, "advance"), coi: "" }, run),
    (error: unknown) => (error as { code?: string }).code === "PANEL_COI_REQUIRED",
  );
});

test("a duplicate first-pass line is refused, not averaged", () => {
  const exported = buildPanelExport([replayCase("replay_a")], {
    runId: "panel-test",
    seed: 3,
    suite: "suite",
  });
  const lineOne = parsePanelScoreLine(score(exported.run, "replay_a", "r1", 4, "advance", "first experiment"), exported.run);
  assert.throws(
    () => summarizePanel(exported.run, [lineOne, lineOne]),
    (error: unknown) => (error as { code?: string }).code === "PANEL_DUPLICATE_LINE",
  );
});

test("markdown leads with the interval and shows both rationales", () => {
  const exported = buildPanelExport([replayCase("replay_a")], {
    runId: "panel-test",
    seed: 3,
    suite: "suite",
  });
  const summary = summarizePanel(exported.run, [
    score(exported.run, "replay_a", "r1", 4, "advance", "first experiment: strip assay"),
    score(exported.run, "replay_a", "r2", 1, "stop", "missing readout evidence"),
  ]);
  const markdown = renderPanelMarkdown(summary);
  assert.match(markdown, /95% CI/);
  assert.match(markdown, /missing readout evidence/);
  assert.match(markdown, /first experiment: strip assay/);
  const cards = renderPanelCardsMarkdown(exported);
  assert.match(cards, /A low-cost paper strip for replay_a/);
  assert.equal(cards.includes("hidden"), false);
});

function line(
  run: PanelRunRecord,
  caseId: string,
  reviewer: string,
  level: 1 | 2 | 3 | 4 | 5,
  decision: "advance" | "stop",
  role?: "third",
) {
  return {
    run_id: run.run_id,
    case_id: caseId,
    reviewer,
    level,
    decision,
    rationale: "because",
    coi: "none",
    scored_at: "2026-12-08T00:00:00Z",
    ...(role === undefined ? {} : { role }),
  };
}

function score(
  run: PanelRunRecord,
  caseId: string,
  reviewer: string,
  level: 1 | 2 | 3 | 4 | 5,
  decision: "advance" | "stop",
  rationale = "because",
  role?: "third",
) {
  return parsePanelScoreLine({ ...line(run, caseId, reviewer, level, decision, role), rationale }, run);
}
