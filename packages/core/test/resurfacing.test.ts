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

test("resolved ideas and ideas with nothing open are not resurfaced", () => {
  const recommendations = rankResurfacing({
    now: NOW,
    ideas: [
      {
        id: "idea_done",
        title: "Briefed already",
        status: "briefed",
        updated_at: "2026-11-30T00:00:00.000Z",
        open_questions: 3,
      },
      {
        id: "idea_quiet",
        title: "Nothing open",
        status: "incubating",
        updated_at: "2026-11-30T00:00:00.000Z",
      },
      {
        id: "idea_live",
        title: "Live",
        status: "incubating",
        updated_at: "2026-11-30T00:00:00.000Z",
        open_questions: 1,
      },
    ],
  });
  assert.deepEqual(recommendations.map((r) => r.idea_id), ["idea_live"]);
});

test("ranking is deterministic and the clock is an input, not a read of the machine", () => {
  const ideas = [
    {
      id: "idea_old",
      title: "Old but open",
      status: "developed" as const,
      updated_at: "2026-11-01T00:00:00.000Z",
      open_questions: 1,
    },
    {
      id: "idea_new",
      title: "Fresh and open",
      status: "verifying" as const,
      updated_at: "2026-12-01T00:00:00.000Z",
      open_questions: 1,
    },
  ];
  const first = rankResurfacing({ now: NOW, ideas });
  const second = rankResurfacing({ now: NOW, ideas });
  assert.deepEqual(first, second);
  assert.deepEqual(first.map((r) => r.idea_id), ["idea_new", "idea_old"]);
  assert.ok((first[0]?.score ?? 0) > (first[1]?.score ?? 0));
  const later = rankResurfacing({ now: "2027-12-02T00:00:00.000Z", ideas });
  assert.ok(
    (later[0]?.evidence.recency ?? 0) < (first[0]?.evidence.recency ?? 0),
    "the same idea decays when the caller moves the clock forward",
  );
});

test("a caller-supplied relevance weights the score and is validated", () => {
  const base = {
    id: "idea_weight",
    title: "Weighted",
    status: "incubating" as const,
    updated_at: "2026-12-01T00:00:00.000Z",
    open_questions: 2,
  };
  const neutral = rankResurfacing({ now: NOW, ideas: [base] })[0];
  const weighted = rankResurfacing({ now: NOW, ideas: [{ ...base, relevance: 0.5 }] })[0];
  assert.equal(weighted?.evidence.relevance, 0.5);
  assert.equal(weighted?.score, (neutral?.score ?? 0) * 0.5);
  assert.throws(
    () => rankResurfacing({ now: NOW, ideas: [{ ...base, relevance: 2 }] }),
    RangeError,
  );
});
