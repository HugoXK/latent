/**
 * Byte-level golden files for the three brief exports.
 *
 * The `Brief` in `golden/brief.fixture.json` is a real `compileBrief` output
 * with one field pinned: `compileBrief` mints `id` with `newId()` (time plus
 * random bytes), so the golden test pins `brf_golden0001` to keep the files
 * stable. The first test recompiles the same input and fails when the fixture
 * drifts from the compiler.
 *
 * Regenerate the fixture and the three goldens with (never hand-edit them):
 *
 *   UPDATE_GOLDEN=1 node --test packages/core/test/exporters-golden.test.ts
 */
import test from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import {
  compileBrief,
  diffBriefs,
  exportBriefHtml,
  exportBriefJson,
  renderBriefMarkdown,
} from "../src/index.js";
import type { Brief, Claim, Gate, Idea } from "../src/index.js";

const GOLDEN_DIR = fileURLToPath(new URL("./golden/", import.meta.url));
const UPDATE = process.env.UPDATE_GOLDEN === "1";
const REGENERATE =
  "regenerate with: UPDATE_GOLDEN=1 node --test packages/core/test/exporters-golden.test.ts";

const NOW_BEFORE = "2026-11-25T00:00:00Z";
const NOW_AFTER = "2026-12-02T09:30:00Z";
const FIXTURE_ID = "brf_golden0001";

function idea(): Idea {
  return {
    id: "idea_test0001",
    version: 3,
    title: "soil biosensor",
    one_liner: "A soil microbial biosensor for field heavy-metal detection.",
    status: "viable",
    hypotheses: [
      {
        id: "hyp_1",
        variant: "conservative",
        statement: "Use a characterised whole-cell reporter.",
        confidence: 0.4,
        confidence_basis: "B",
      },
    ],
    assumptions: [
      { id: "asm_1", statement: "readout", status: "confirmed", risk: "high" },
    ],
    claims: ["clm_1"],
    open_questions: [
      {
        id: "q_1",
        question: "What is the one measurable number?",
        expected_information_gain: 0.7,
        answered: false,
      },
    ],
  };
}

function gate(): Gate {
  return {
    id: "gate_test0001",
    name: "measurable readout",
    status: "pass",
    criteria: "dose response",
    falsifier: "no response",
    fallback: "change_readout",
    hard: true,
    decided_by: "human",
  };
}

function claim(): Claim {
  return {
    id: "clm_1",
    text: "The host and readout are not yet confirmed.",
    status: "unknown",
    confidence: 0.2,
    confidence_basis: "C",
    sources: [],
  };
}

function compileAt(now: string): Brief {
  return compileBrief({
    idea: idea(),
    claims: [claim()],
    gates: [gate()],
    now,
    extraRisks: [
      {
        risk: "field calibration drifts",
        trigger: "a second site reads 20% off",
        fallback: "compute_only",
      },
      {
        risk: "regulatory review stalls",
        trigger: "the safety dossier is rejected",
        fallback: "reduce_scope",
      },
    ],
    collisions: [
      {
        kind: "mechanism",
        prior_id: "pa_1",
        prior_label: "Prior soil sensor",
        severity: "medium",
        note: "same reporter family",
        claim_ids: ["clm_1"],
        source_url: "https://example.org/prior",
      },
    ],
    sections: [{ title: "Components", text: "reporter, reader, housing" }],
  });
}

/** `id` is minted per compile; pin it so the goldens stay byte-stable. */
function goldenBrief(): Brief {
  return { ...compileAt(NOW_BEFORE), id: FIXTURE_ID };
}

function normalize(text: string, from: string, to: string): string {
  return text.split(from).join(to);
}

function goldenPath(name: string): string {
  return `${GOLDEN_DIR}${name}`;
}

function assertGolden(name: string, actual: string): void {
  if (UPDATE) {
    mkdirSync(GOLDEN_DIR, { recursive: true });
    writeFileSync(goldenPath(name), actual, "utf8");
    return;
  }
  const expected = readFileSync(goldenPath(name), "utf8");
  assert.equal(actual, expected, `${name} is stale; ${REGENERATE}`);
}

test("the checked-in fixture is a fresh compile and its exports match the goldens", () => {
  const brief = goldenBrief();
  assertGolden("brief.fixture.json", `${JSON.stringify(brief, null, 2)}\n`);
  assertGolden("brief.export.json", exportBriefJson(brief));
  assertGolden("brief.export.html", exportBriefHtml(brief));
  assertGolden("brief.export.md", renderBriefMarkdown(brief));
});

test("two compiles that differ only in id and compiled_at export identically and diff to nothing", () => {
  const before = compileAt(NOW_BEFORE);
  const after = compileAt(NOW_AFTER);
  assert.notEqual(before.compiled_at, after.compiled_at);

  const normalizedJson = (brief: Brief): string =>
    normalize(
      normalize(exportBriefJson(brief), brief.id, "<brief_id>"),
      brief.compiled_at ?? "",
      "<compiled_at>",
    );
  assert.equal(normalizedJson(after), normalizedJson(before));

  assert.equal(
    normalize(renderBriefMarkdown(after), NOW_AFTER, "<compiled_at>"),
    normalize(renderBriefMarkdown(before), NOW_BEFORE, "<compiled_at>"),
  );
  assert.equal(exportBriefHtml(after), exportBriefHtml(before));

  assert.deepEqual(diffBriefs(before, after), {
    added_evidence: [],
    removed_evidence: [],
    added_unknowns: [],
    removed_unknowns: [],
    added_collisions: [],
    removed_collisions: [],
    added_risks: [],
    removed_risks: [],
    changed_risks: [],
    one_liner_changed: false,
  });
});

test("exporting the same brief twice is byte-identical", () => {
  const brief = goldenBrief();
  assert.equal(exportBriefJson(brief), exportBriefJson(brief));
  assert.equal(exportBriefHtml(brief), exportBriefHtml(brief));
  assert.equal(renderBriefMarkdown(brief), renderBriefMarkdown(brief));
});
