import test from "node:test";
import assert from "node:assert/strict";

import {
  assertNoSilentResurfacingEdits,
  resurfacingDigestWindow,
  resurfacingEvalReport,
  resurfacingIdeaState,
  ResurfacingSilentEditError,
  resurfacingStableId,
} from "../src/index.js";
import type {
  Idea,
  ResurfacingEvalReport,
  ResurfacingRecordedEvent,
} from "../src/index.js";

/**
 * `#712`: the weekly-digest acceptance harness. The fixture is a synthetic
 * owner history in the exact `#714` event shape. Its numbers are known before
 * the harness runs: two active owners with one acceptance between them, plus a
 * third owner whose window was shown but never decided (a truthful zero).
 */
const NOW = new Date("2026-12-22T07:00:00.000Z");
const WINDOW = "2026-W52";
const PREVIOUS = "2026-W51";

function resurfacing(
  ownerId: string,
  ideaId: string,
  type: "resurface.shown" | "resurface.accepted" | "resurface.ignored",
  window: string,
  at: string,
): ResurfacingRecordedEvent {
  return {
    type,
    at,
    data: {
      owner_id: ownerId,
      idea_id: ideaId,
      digest_window: window,
      stable_id: resurfacingStableId(ownerId, window, ideaId),
      principal_id: "analyst_fixture",
      principal_kind: "human",
    },
  };
}

function fixture(): ResurfacingRecordedEvent[] {
  return [
    // owner_alpha: two shown, one accepted, one ignored.
    resurfacing("owner_alpha", "idea_a1", "resurface.shown", WINDOW, "2026-12-21T09:00:00.000Z"),
    resurfacing("owner_alpha", "idea_a2", "resurface.shown", WINDOW, "2026-12-21T09:00:00.000Z"),
    resurfacing("owner_alpha", "idea_a1", "resurface.accepted", WINDOW, "2026-12-21T10:00:00.000Z"),
    resurfacing("owner_alpha", "idea_a2", "resurface.ignored", WINDOW, "2026-12-21T10:01:00.000Z"),
    // A previous window must not leak into this week's sample.
    resurfacing("owner_alpha", "idea_old", "resurface.shown", PREVIOUS, "2026-12-14T09:00:00.000Z"),
    resurfacing("owner_alpha", "idea_old", "resurface.accepted", PREVIOUS, "2026-12-14T10:00:00.000Z"),
    // owner_beta: one shown, accepted.
    resurfacing("owner_beta", "idea_b1", "resurface.shown", WINDOW, "2026-12-21T11:00:00.000Z"),
    resurfacing("owner_beta", "idea_b1", "resurface.accepted", WINDOW, "2026-12-21T12:00:00.000Z"),
    // owner_zero: shown, never decided. Its acceptance rate is honestly zero.
    resurfacing("owner_zero", "idea_z1", "resurface.shown", WINDOW, "2026-12-21T13:00:00.000Z"),
  ];
}

function byOwner(report: ResurfacingEvalReport, ownerId: string) {
  const user = report.users.find((candidate) => candidate.owner_id === ownerId);
  assert.ok(user, `missing ${ownerId}`);
  return user;
}

test("a known synthetic history reports its per-owner counts and total sample", () => {
  const report = resurfacingEvalReport(fixture(), { now: NOW });
  assert.equal(report.generated_at, NOW.toISOString());
  assert.equal(report.digest_window, WINDOW);
  assert.equal(report.active_users, 3);
  assert.equal(report.shown, 4);
  assert.equal(report.accepted, 2);
  assert.equal(report.ignored, 1);
  assert.equal(report.accept_rate, 0.5);
  assert.equal(report.sample_size, 4);

  const alpha = byOwner(report, "owner_alpha");
  assert.equal(alpha.shown, 2);
  assert.equal(alpha.accepted, 1);
  assert.equal(alpha.ignored, 1);
  assert.equal(alpha.accept_rate, 0.5);
  assert.equal(alpha.sample_size, 2);
  assert.equal(alpha.active, true);

  const beta = byOwner(report, "owner_beta");
  assert.equal(beta.shown, 1);
  assert.equal(beta.accepted, 1);
  assert.equal(beta.ignored, 0);
  assert.equal(beta.accept_rate, 1);
  assert.equal(beta.sample_size, 1);

  // owner_zero is reported as a real sample with no acceptance, not omitted.
  const zero = byOwner(report, "owner_zero");
  assert.equal(zero.shown, 1);
  assert.equal(zero.accepted, 0);
  assert.equal(zero.ignored, 0);
  assert.equal(zero.accept_rate, 0);
  assert.equal(zero.sample_size, 1);
  assert.equal(zero.active, true);
});

test("ordinary owner events do not create an unknown user row", () => {
  const report = resurfacingEvalReport(
    [
      resurfacing(
        "owner_alpha",
        "idea_a1",
        "resurface.shown",
        WINDOW,
        "2026-12-21T09:00:00.000Z",
      ),
      {
        type: "fragment.captured",
        at: "2026-12-21T08:00:00.000Z",
        data: { kind: "text" },
      },
    ],
    { now: NOW },
  );

  assert.deepEqual(
    report.users.map((user) => user.owner_id),
    ["owner_alpha"],
  );
  assert.equal(report.active_users, 1);
  assert.equal(report.sample_size, 1);
  assert.equal(byOwner(report, "owner_alpha").shown, 1);
  assert.equal(byOwner(report, "owner_alpha").accepted, 0);
  assert.equal(byOwner(report, "owner_alpha").sample_size, 1);
});

test("a purely zero-accepted history reports zero honestly", () => {
  const events = [
    resurfacing("owner_zero", "idea_z1", "resurface.shown", WINDOW, "2026-12-21T13:00:00.000Z"),
    resurfacing("owner_zero", "idea_z2", "resurface.shown", WINDOW, "2026-12-21T13:00:00.000Z"),
  ];
  const report = resurfacingEvalReport(events, { now: NOW });
  assert.deepEqual(report.users[0], {
    owner_id: "owner_zero",
    digest_window: WINDOW,
    shown: 2,
    accepted: 0,
    ignored: 0,
    accept_rate: 0,
    sample_size: 2,
    active: true,
  });
  assert.equal(report.accepted, 0);
  assert.equal(report.accept_rate, 0);
  assert.equal(report.sample_size, 2);
});

test("the same history and clock always give the same report", () => {
  const first = resurfacingEvalReport(fixture(), { now: NOW });
  const second = resurfacingEvalReport(fixture(), { now: NOW });
  assert.deepEqual(first, second);
});

test("an explicit digest window overrides the clock for replay", () => {
  const report = resurfacingEvalReport(fixture(), {
    now: NOW,
    digestWindow: PREVIOUS,
  });
  assert.equal(report.digest_window, PREVIOUS);
  assert.equal(report.sample_size, 1);
  assert.equal(byOwner(report, "owner_alpha").accepted, 1);
});

test("LATENT_NOW's UTC ISO week is the default digest window", () => {
  assert.equal(
    resurfacingDigestWindow(new Date("2026-12-22T00:00:00.000Z")),
    "2026-W52",
  );
  assert.equal(
    resurfacingDigestWindow(new Date("2026-12-31T23:59:59.999Z")),
    "2026-W53",
  );
  assert.equal(
    resurfacingDigestWindow(new Date("2027-01-01T00:00:00.000Z")),
    "2026-W53",
  );
  assert.equal(
    resurfacingDigestWindow(new Date("2025-12-29T00:00:00.000Z")),
    "2026-W01",
  );
  assert.throws(() => resurfacingDigestWindow(new Date("nope")), RangeError);
});

const idea: Idea = {
  id: "idea_silent",
  version: 1,
  title: "soil biosensor",
  one_liner: "A fixture idea.",
  status: "viable",
  hypotheses: [],
  assumptions: [],
  claims: [],
  updated_at: "2026-12-21T09:00:00.000Z",
};

test("a digest that edits, adds or removes an idea fails the no-silent-edit guard", () => {
  const before = [resurfacingIdeaState(idea)];

  assert.doesNotThrow(() =>
    assertNoSilentResurfacingEdits(before, [resurfacingIdeaState({ ...idea })]),
  );

  const mutated = { ...idea, status: "killed" as const };
  assert.throws(
    () =>
      assertNoSilentResurfacingEdits(before, [
        resurfacingIdeaState(mutated),
      ]),
    (error: unknown) =>
      error instanceof ResurfacingSilentEditError &&
      error.idea_ids[0] === idea.id &&
      /changed idea state silently/.test(error.message),
  );

  // A digest may not quietly introduce or drop an idea either.
  assert.throws(
    () =>
      assertNoSilentResurfacingEdits(before, [
        resurfacingIdeaState(idea),
        resurfacingIdeaState({ ...idea, id: "idea_added" }),
      ]),
    ResurfacingSilentEditError,
  );
  assert.throws(
    () => assertNoSilentResurfacingEdits(before, []),
    ResurfacingSilentEditError,
  );
});
