import assert from "node:assert/strict";
import test from "node:test";

import { reconstructionMetrics } from "../src/reconstruction-metrics.js";

/** An event row as `store.listEvents` returns it. */
function event(type: string, at: string, data: Record<string, unknown> = {}) {
  return { id: `evt_${type}_${at}`, at, type, subject: String(data.idea_id ?? "idea_1"), data };
}

const NOW = new Date("2026-12-05T12:00:00.000Z");

/** A `shown` event: one idea, its variants, so each variant is one chance. */
function shown(ideaId: string, variants: string[], at: string) {
  return event("reconstruction.shown", at, { idea_id: ideaId, variants });
}

/** A decision, named the way `recordReconstructionDecision` writes it. */
function decision(
  kind: "accepted" | "kept" | "edited" | "deleted",
  ideaId: string,
  variant: string,
  at: string,
  extra: Record<string, unknown> = {},
) {
  return event(`reconstruction.${kind}`, at, {
    reconstruction_id: `${ideaId}#${variant}`,
    idea_id: ideaId,
    variant,
    ...extra,
  });
}

/** `n` one-variant showings, one minute apart, so a test can build a sample. */
function showings(n: number, startMinute = 0) {
  return Array.from({ length: n }, (_, i) =>
    shown(`idea_${i}`, ["conservative"], new Date(NOW.getTime() - (i + startMinute) * 60_000).toISOString()),
  );
}

test("accept rate counts accepted over shown variants", () => {
  const events = [
    ...showings(40),
    ...Array.from({ length: 25 }, (_, i) =>
      decision("accepted", `idea_${i}`, "conservative", new Date(NOW.getTime() - i * 60_000).toISOString()),
    ),
  ];

  const metrics = reconstructionMetrics(events, { windowDays: 7, now: NOW });

  assert.equal(metrics.shown, 40);
  assert.equal(metrics.accepted, 25);
  assert.equal(metrics.accept_rate, 0.625);
  assert.equal(metrics.sample_size, 40);
});

test("keep rate counts kept over shown, not over accepted", () => {
  const events = [
    ...showings(10),
    ...Array.from({ length: 4 }, (_, i) =>
      decision("accepted", `idea_${i}`, "conservative", new Date(NOW.getTime() - i * 60_000).toISOString()),
    ),
    ...Array.from({ length: 3 }, (_, i) =>
      decision("kept", `idea_${i + 4}`, "conservative", new Date(NOW.getTime() - i * 60_000).toISOString()),
    ),
  ];

  const metrics = reconstructionMetrics(events, { windowDays: 7, now: NOW });

  assert.equal(metrics.keep_rate, 0.3, "kept over shown, not kept over accepted");
});

test("the same decision recorded twice is one decision, not two", () => {
  const events = [
    shown("idea_1", ["conservative"], "2026-12-05T10:00:00.000Z"),
    decision("accepted", "idea_1", "conservative", "2026-12-05T10:01:00.000Z"),
    decision("accepted", "idea_1", "conservative", "2026-12-05T10:02:00.000Z"),
  ];

  const metrics = reconstructionMetrics(events, { windowDays: 7, now: NOW });

  assert.equal(metrics.shown, 1);
  assert.equal(metrics.accepted, 1, "a retried command must not double the numerator");
  assert.equal(metrics.accept_rate, 1, "a rate above one must not be representable");
});

test("accept then delete is one decision, the last one", () => {
  const events = [
    shown("idea_1", ["conservative"], "2026-12-05T10:00:00.000Z"),
    decision("accepted", "idea_1", "conservative", "2026-12-05T10:01:00.000Z"),
    decision("deleted", "idea_1", "conservative", "2026-12-05T10:05:00.000Z"),
  ];

  const metrics = reconstructionMetrics(events, { windowDays: 7, now: NOW });

  assert.equal(metrics.accepted, 0, "a changed mind is not a second accept");
  assert.equal(metrics.deleted, 1);
  assert.equal(metrics.accept_rate, 0);
});

test("three variants are three chances, and an unshown idea is not a denominator", () => {
  const events = [
    shown("idea_1", ["conservative", "ambitious", "lateral"], "2026-12-05T10:00:00.000Z"),
    decision("accepted", "idea_1", "conservative", "2026-12-05T10:01:00.000Z"),
    // Never shown: a decision here would be a numerator without a denominator.
    decision("accepted", "idea_ghost", "conservative", "2026-12-05T10:02:00.000Z"),
  ];

  const metrics = reconstructionMetrics(events, { windowDays: 7, now: NOW });

  assert.equal(metrics.shown, 3);
  assert.equal(metrics.accepted, 1);
  assert.equal(metrics.accept_rate, 0.3333);
});

test("the same variants shown twice are one chance each", () => {
  const events = [
    shown("idea_1", ["conservative"], "2026-12-05T10:00:00.000Z"),
    shown("idea_1", ["conservative"], "2026-12-05T10:05:00.000Z"),
    decision("accepted", "idea_1", "conservative", "2026-12-05T10:06:00.000Z"),
  ];

  const metrics = reconstructionMetrics(events, { windowDays: 7, now: NOW });

  assert.equal(metrics.shown, 1);
  assert.equal(metrics.accept_rate, 1);
});

test("a window boundary excludes an event exactly one millisecond too old", () => {
  const inside = shown("idea_1", ["conservative"], "2026-12-01T12:00:00.000Z");
  const outside = shown("idea_2", ["conservative"], "2026-11-28T11:59:59.999Z");

  const metrics = reconstructionMetrics([inside, outside], { windowDays: 7, now: NOW });

  assert.equal(metrics.shown, 1, "the window is inclusive at its start and nothing older");
});

test("a decision whose showing is outside the window is not counted", () => {
  const events = [
    shown("idea_1", ["conservative"], "2026-11-01T10:00:00.000Z"),
    decision("accepted", "idea_1", "conservative", "2026-12-05T10:00:00.000Z"),
  ];

  const metrics = reconstructionMetrics(events, { windowDays: 7, now: NOW });

  assert.equal(metrics.shown, 0);
  assert.equal(metrics.accepted, 0, "the denominator and the numerator share one window");
});

test("a corrupt timestamp does not widen the denominator", () => {
  const metrics = reconstructionMetrics(
    [event("reconstruction.shown", "not a date", { idea_id: "idea_1", variants: ["conservative"] })],
    { windowDays: 7, now: NOW },
  );

  assert.equal(metrics.shown, 0);
});

test("no data is reported as zero and low sample, not as a rate", () => {
  const metrics = reconstructionMetrics([], { windowDays: 7, now: NOW });

  assert.equal(metrics.shown, 0);
  assert.equal(metrics.accept_rate, 0);
  assert.equal(metrics.keep_rate, 0);
  assert.equal(metrics.sample_size, 0);
  assert.equal(metrics.low_sample, true);
  assert.match(metrics.bias_note, /样本不足，仅作方向参考/);
});

test("a sample under thirty says so instead of printing a confident rate", () => {
  const events = [
    ...showings(5),
    decision("accepted", "idea_0", "conservative", "2026-12-05T11:00:00.000Z"),
  ];

  const metrics = reconstructionMetrics(events, { windowDays: 7, now: NOW });

  assert.equal(metrics.sample_size, 5);
  assert.equal(metrics.low_sample, true);
  assert.equal(metrics.accept_rate, 0.2);
  assert.match(metrics.bias_note, /样本不足，仅作方向参考/);
});

test("thirty shown is enough to drop the low-sample warning", () => {
  const metrics = reconstructionMetrics(showings(30), { windowDays: 7, now: NOW });

  assert.equal(metrics.low_sample, false);
  assert.doesNotMatch(metrics.bias_note, /样本不足/);
  assert.match(metrics.bias_note, /自选样本|self-selected/);
});

test("an edit records distance and an unrelated event is ignored", () => {
  const events = [
    shown("idea_1", ["conservative"], "2026-12-05T10:00:00.000Z"),
    decision("edited", "idea_1", "conservative", "2026-12-05T10:01:00.000Z", { diff_size: 12 }),
    event("idea.developed", "2026-12-05T10:01:00.000Z"),
    event("unrelated.thing", "2026-12-05T10:02:00.000Z"),
  ];

  const metrics = reconstructionMetrics(events, { windowDays: 7, now: NOW });

  assert.equal(metrics.shown, 1);
  assert.equal(metrics.accepted, 0);
  assert.equal(metrics.kept, 0);
  assert.equal(metrics.edited, 1);
  assert.equal(metrics.mean_edit_size, 12);
});
