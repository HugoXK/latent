import test from "node:test";
import assert from "node:assert/strict";

import { rankResurfacing } from "../src/index.js";

const NOW = "2026-12-02T00:00:00.000Z";
const EPSILON = 1e-12;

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

  // Hand-computed, against the shipped constants rather than re-derived from
  // `evidence`: 2026-11-28T00:00Z -> 2026-12-02T00:00Z is exactly 4 days, the
  // half-life is 14 days, so recency is 0.5 ** (4 / 14) = 0.820335356007638 and the
  // score with two open questions is 2 x 0.820335356007638 = 1.640670712015276.
  assert.equal(evidence.age_days, 4, "age_days is the real distance from updated_at to now");
  assert.equal(evidence.unresolved_questions, 2);
  assert.equal(evidence.unresolved_claims, 0);
  assert.equal(evidence.unresolved, 2);
  assert.ok(
    Math.abs(evidence.recency - 0.820335356007638) < EPSILON,
    `recency for 4 days should be 0.820335356007638, got ${evidence.recency}`,
  );
  assert.ok(
    Math.abs((recommendation?.score ?? 0) - 1.640670712015276) < EPSILON,
    `score should be 1.640670712015276, got ${recommendation?.score}`,
  );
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
        id: "idea_learned",
        title: "Learned already",
        status: "learned",
        updated_at: "2026-11-30T00:00:00.000Z",
        open_questions: 2,
      },
      {
        id: "idea_killed",
        title: "Killed on purpose",
        status: "killed",
        updated_at: "2026-11-30T00:00:00.000Z",
        open_questions: 1,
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

test("recency halves every 14 days: 4 days is 0.820335356007638, 14 days is exactly 0.5", () => {
  const [fourDays] = rankResurfacing({
    now: NOW,
    ideas: [
      {
        id: "idea_4d",
        title: "Four days old",
        status: "incubating",
        updated_at: "2026-11-28T00:00:00.000Z",
        open_questions: 1,
      },
    ],
  });
  assert.equal(fourDays?.evidence.age_days, 4);
  assert.ok(
    Math.abs((fourDays?.evidence.recency ?? 0) - 0.820335356007638) < EPSILON,
    `4 days should give 0.820335356007638, got ${fourDays?.evidence.recency}`,
  );
  assert.ok(
    Math.abs((fourDays?.score ?? 0) - 0.820335356007638) < EPSILON,
    `score with one open question should equal recency, got ${fourDays?.score}`,
  );

  const [fourteenDays] = rankResurfacing({
    now: NOW,
    ideas: [
      {
        id: "idea_14d",
        title: "Fourteen days old",
        status: "incubating",
        updated_at: "2026-11-18T00:00:00.000Z",
        open_questions: 1,
      },
    ],
  });
  assert.equal(fourteenDays?.evidence.age_days, 14);
  assert.ok(
    Math.abs((fourteenDays?.evidence.recency ?? 0) - 0.5) < EPSILON,
    `14 days is one half-life, so recency should be exactly 0.5, got ${fourteenDays?.evidence.recency}`,
  );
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
