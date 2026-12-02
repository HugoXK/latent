import test from "node:test";
import assert from "node:assert/strict";

import { rankResurfacing } from "../src/index.js";

const NOW = "2026-12-02T00:00:00.000Z";

test("a resurfacing recommendation is explainable: reason and evidence reproduce the score", () => {
  const recommendations = rankResurfacing({
    now: NOW,
    ideas: [
      {
        id: "idea_sensor",
        title: "Arsenic sensor",
        status: "incubating",
        updated_at: "2026-11-28T00:00:00.000Z",
        open_questions: 2,
        unresolved_claims: 0,
      },
    ],
  });
  assert.equal(recommendations.length, 1);
  const [recommendation] = recommendations;
  assert.equal(recommendation?.idea_id, "idea_sensor");
  const evidence = recommendation?.evidence;
  assert.ok(evidence, "every recommendation carries evidence");
  assert.equal(
    recommendation?.score,
    evidence.relevance * evidence.recency * evidence.unresolved,
  );
  assert.ok(evidence.relevance > 0 && evidence.recency > 0);
  assert.ok(
    (evidence.unresolved_questions ?? 0) > 0,
    "the unresolved factor names its input, not a bare number",
  );
  assert.match(recommendation?.reason ?? "", /Arsenic sensor/);
  assert.match(recommendation?.reason ?? "", /unresolved/);
});
