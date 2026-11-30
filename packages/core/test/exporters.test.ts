import test from "node:test";
import assert from "node:assert/strict";
import {
  diffBriefs,
  escapeHtml,
  exportBriefHtml,
  exportBriefJson,
  renderBriefDiffMarkdown,
} from "../src/index.js";
import type { Brief } from "../src/index.js";

function brief(overrides: Partial<Brief> = {}): Brief {
  return {
    id: "brf_test0001",
    idea_id: "idea_test0001",
    idea_version: 1,
    one_liner: "<script>alert(1)</script>",
    problem: { text: "p" },
    approach: { text: "a" },
    evidence: ["clm_1"],
    risks: [{ risk: "r", trigger: "t", fallback: "reduce_scope" }],
    collisions: [
      {
        kind: "interface",
        prior_id: "pa_1",
        prior_label: "Prior",
        severity: "medium",
        note: "n",
      },
    ],
    sections: [{ title: "Components", text: "x" }],
    next_steps: ["n"],
    unknowns: ["u"],
    validators: [],
    compiled_at: "2026-11-25T00:00:00Z",
    ...overrides,
  };
}

test("HTML escapes user content and renders every section", () => {
  const html = exportBriefHtml(brief());
  assert.match(html, /&lt;script&gt;/);
  assert.doesNotMatch(html, /<script>alert/);
  assert.match(html, /<h2>Components<\/h2>/);
  assert.match(html, /Novelty and collisions/);
  assert.match(html, /<!doctype html>/);
});

test("escapeHtml covers the five characters", () => {
  assert.equal(escapeHtml(`<>&"'`), "&lt;&gt;&amp;&quot;&#39;");
});

test("JSON export round-trips", () => {
  const parsed = JSON.parse(exportBriefJson(brief())) as Brief;
  assert.equal(parsed.one_liner, "<script>alert(1)</script>");
});

test("the diff reports added and removed evidence, unknowns and collisions", () => {
  const previous = brief();
  const next = brief({
    evidence: ["clm_2"],
    unknowns: ["u2"],
    collisions: [
      {
        kind: "mechanism",
        prior_id: "pa_2",
        prior_label: "Prior 2",
        severity: "high",
        note: "n2",
      },
    ],
  });
  const diff = diffBriefs(previous, next);
  assert.deepEqual(diff.added_evidence, ["clm_2"]);
  assert.deepEqual(diff.removed_evidence, ["clm_1"]);
  assert.deepEqual(diff.added_unknowns, ["u2"]);
  assert.deepEqual(diff.removed_unknowns, ["u"]);
  assert.deepEqual(diff.added_collisions, ["mechanism:pa_2"]);
  assert.deepEqual(diff.removed_collisions, ["interface:pa_1"]);
  assert.match(renderBriefDiffMarkdown(diff), /# Brief diff/);
});

test("HTML renders the collision status, claims and source", () => {
  const html = exportBriefHtml(
    brief({
      collision_check: { status: "checked", note: "1 collision found." },
      collisions: [
        {
          kind: "mechanism",
          prior_id: "pa_1",
          prior_label: "Prior",
          severity: "high",
          note: "collides",
          claim_ids: ["clm_1"],
          source_url: "https://example.org/pa_1",
        },
      ],
    }),
  );
  assert.match(html, /Novelty and collisions/);
  assert.match(html, /Status: <strong>checked<\/strong>/);
  assert.match(html, /https:\/\/example\.org\/pa_1/);
  assert.match(html, /clm_1/);
});

test("HTML says when the novelty check did not run", () => {
  const html = exportBriefHtml(brief());
  assert.match(html, /Status: <strong>not_checked<\/strong>/);
  assert.match(html, /not a clean result/);
});

test("HTML escapes hostile claim and source values", () => {
  const html = exportBriefHtml(
    brief({
      collisions: [
        {
          kind: "mechanism",
          prior_id: "pa_1",
          prior_label: "Prior",
          severity: "high",
          note: "collides",
          claim_ids: ["<script>alert(1)</script>"],
          source_url: "https://example.org/?q=<script>",
        },
      ],
    }),
  );
  assert.equal(html.includes("<script>alert(1)</script>"), false);
  assert.match(html, /&lt;script&gt;/);
});

test("the diff reports a risk added", () => {
  const diff = diffBriefs(
    brief({ risks: [{ risk: "cost", trigger: "budget overrun", fallback: "reduce_scope" }] }),
    brief({
      risks: [
        { risk: "cost", trigger: "budget overrun", fallback: "reduce_scope" },
        { risk: "safety", trigger: "unsafe output", fallback: "change_readout" },
      ],
    }),
  );
  assert.deepEqual(diff.added_risks, ["safety"]);
  assert.deepEqual(diff.removed_risks, []);
  assert.deepEqual(diff.changed_risks, []);
});

test("the diff reports a risk removed", () => {
  const diff = diffBriefs(
    brief({
      risks: [
        { risk: "cost", trigger: "budget overrun", fallback: "reduce_scope" },
        { risk: "timeline", trigger: "schedule slip", fallback: "compute_only" },
      ],
    }),
    brief({ risks: [{ risk: "cost", trigger: "budget overrun", fallback: "reduce_scope" }] }),
  );
  assert.deepEqual(diff.added_risks, []);
  assert.deepEqual(diff.removed_risks, ["timeline"]);
  assert.deepEqual(diff.changed_risks, []);
});

test("the diff reports a risk whose trigger changed with before and after", () => {
  const diff = diffBriefs(
    brief({ risks: [{ risk: "safety", trigger: "unsafe output", fallback: "change_readout" }] }),
    brief({
      risks: [
        { risk: "safety", trigger: "unsafe output shown to a user", fallback: "change_readout" },
      ],
    }),
  );
  assert.deepEqual(diff.added_risks, []);
  assert.deepEqual(diff.removed_risks, []);
  assert.deepEqual(diff.changed_risks, [
    {
      risk: "safety",
      previous: { trigger: "unsafe output", fallback: "change_readout" },
      next: { trigger: "unsafe output shown to a user", fallback: "change_readout" },
    },
  ]);
});

test("the diff renderer lists the three risk sections and writes - none when empty", () => {
  const markdown = renderBriefDiffMarkdown(diffBriefs(brief(), brief()));
  assert.match(markdown, /## Risks added\n\n- none/);
  assert.match(markdown, /## Risks removed\n\n- none/);
  assert.match(markdown, /## Risks changed\n\n- none/);
});

test("the diff renderer writes one bullet per changed risk, not two", () => {
  const markdown = renderBriefDiffMarkdown(
    diffBriefs(
      brief({
        risks: [{ risk: "safety", trigger: "unsafe output", fallback: "change_readout" }],
      }),
      brief({ risks: [{ risk: "safety", trigger: "unsafe output shown", fallback: "compute_only" }] }),
    ),
  );
  assert.match(
    markdown,
    /^## Risks changed\n\n- safety: trigger "unsafe output" → "unsafe output shown"; fallback "change_readout" → "compute_only"$/m,
  );
  assert.doesNotMatch(markdown, /^- - /m);
});

test("the diff renderer escapes a pipe in a risk field so the item cannot break", () => {
  const markdown = renderBriefDiffMarkdown(
    diffBriefs(
      brief({ risks: [{ risk: "a|b", trigger: "x\ny", fallback: "compute_only" }] }),
      brief({ risks: [{ risk: "a|b", trigger: "x y", fallback: "compute_only" }] }),
    ),
  );
  assert.match(markdown, /^## Risks changed\n\n- a\\\|b: trigger "x y" → "x y"/m);
});

test("the diff tolerates a Brief whose risks array is absent", () => {
  const withoutRisks = { ...brief(), risks: undefined } as unknown as Brief;
  const diff = diffBriefs(withoutRisks, brief());
  assert.deepEqual(diff.added_risks, ["r"]);
  assert.deepEqual(diff.removed_risks, []);
});

test("a duplicate risk text collapses to the last occurrence", () => {
  const diff = diffBriefs(
    brief({
      risks: [
        { risk: "dup", trigger: "first", fallback: "reduce_scope" },
        { risk: "dup", trigger: "second", fallback: "reduce_scope" },
      ],
    }),
    brief({
      risks: [
        { risk: "dup", trigger: "first", fallback: "reduce_scope" },
        { risk: "dup", trigger: "third", fallback: "reduce_scope" },
      ],
    }),
  );
  assert.deepEqual(diff.changed_risks, [
    {
      risk: "dup",
      previous: { trigger: "second", fallback: "reduce_scope" },
      next: { trigger: "third", fallback: "reduce_scope" },
    },
  ]);
});
