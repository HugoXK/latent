import test from "node:test";
import assert from "node:assert/strict";
import { diffBriefVersions } from "../src/exporters.js";
import type { Brief } from "../src/types.js";

/**
 * #191 AC2: two stored versions of one brief, and the diff a reader needs.
 * The red half: `diffBriefVersions` does not exist at the unbroken tip, so this
 * module fails to import; `diffBriefs` also cannot see a severity change, which
 * the third case pins.
 */

const base: Brief = {
  id: "brf_191",
  idea_id: "idea_191",
  idea_version: 1,
  one_liner: "A collar that logs heat stress in the barn",
  problem: { text: "Farmers learn about heat stress after the herd has lost yield." },
  approach: { text: "A wearable collar samples temperature and humidity every minute." },
  evidence: ["clm_a", "clm_b"],
  risks: [
    { risk: "collar battery", trigger: "samples every minute", fallback: "change_host" as const },
  ],
  collisions: [
    {
      kind: "mechanism" as const,
      prior_id: "prior_1",
      prior_label: "An existing collar",
      severity: "high" as const,
      note: "Same sensing mechanism",
    },
  ],
  next_steps: ["bench test the sensor"],
  unknowns: ["battery life under load"],
  validators: [{ name: "citation" as const, status: "pass" as const }],
};

test("a rewritten approach is reported as a changed claim", () => {
  const next: Brief = {
    ...base,
    approach: { text: "A wristband samples temperature and humidity every minute." },
  };
  const diff = diffBriefVersions(base, next);
  assert.deepEqual(diff.claims.changed, ["approach"]);
  assert.deepEqual(diff.claims.added, []);
  assert.deepEqual(diff.claims.removed, []);
});

test("a dropping collision severity is reported, which diffBriefs cannot see", () => {
  const next: Brief = {
    ...base,
    collisions: [
      { ...base.collisions![0]!, severity: "medium" as const },
    ],
  };
  const diff = diffBriefVersions(base, next);
  assert.deepEqual(diff.collisions.severity_changed, ["mechanism:prior_1"]);
  assert.deepEqual(diff.collisions.added, []);
  assert.deepEqual(diff.collisions.removed, []);
});

test("all five keys are always present, so a caller can render a stable shape", () => {
  const diff = diffBriefVersions(base, base);
  assert.deepEqual(Object.keys(diff).sort(), [
    "claims",
    "collisions",
    "evidence",
    "risks",
    "unknowns",
  ]);
  assert.deepEqual(diff.evidence, { added: [], removed: [] });
  assert.deepEqual(diff.risks, { added: [], removed: [], changed: [] });
});

test("an added risk and a removed unknown are reported", () => {
  const next: Brief = {
    ...base,
    risks: [...base.risks, { risk: "sensor drift", trigger: "twelve months", fallback: "reduce_scope" as const }],
    unknowns: [],
  };
  const diff = diffBriefVersions(base, next);
  assert.deepEqual(diff.risks.added, ["sensor drift"]);
  assert.deepEqual(diff.unknowns.removed, ["battery life under load"]);
});
