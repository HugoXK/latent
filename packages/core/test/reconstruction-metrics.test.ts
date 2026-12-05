import assert from "node:assert/strict";
import test from "node:test";

import { reconstructionMetrics } from "../src/reconstruction-metrics.js";

/** An event row as `store.listEvents` returns it. */
function event(type: string, at: string, data: Record<string, unknown> = {}) {
  return { id: `evt_${type}_${at}`, at, type, subject: String(data.idea_id ?? "idea_1"), data };
}

const NOW = new Date("2026-12-05T12:00:00.000Z");

test("accept rate counts accepted over shown", () => {
  const events = [
    ...Array.from({ length: 40 }, (_, i) =>
      event("reconstruction.shown", new Date(NOW.getTime() - i * 60_000).toISOString()),
    ),
    ...Array.from({ length: 25 }, (_, i) =>
      event("reconstruction.accepted", new Date(NOW.getTime() - i * 60_000).toISOString()),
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
    ...Array.from({ length: 10 }, (_, i) =>
      event("reconstruction.shown", new Date(NOW.getTime() - i * 60_000).toISOString()),
    ),
    ...Array.from({ length: 4 }, (_, i) =>
      event("reconstruction.accepted", new Date(NOW.getTime() - i * 60_000).toISOString()),
    ),
    ...Array.from({ length: 3 }, (_, i) =>
      event("reconstruction.kept", new Date(NOW.getTime() - i * 60_000).toISOString()),
    ),
  ];

  const metrics = reconstructionMetrics(events, { windowDays: 7, now: NOW });

  assert.equal(metrics.keep_rate, 0.3, "kept over shown, not kept over accepted");
});

test("a window boundary excludes an event exactly one millisecond too old", () => {
  const inside = event("reconstruction.shown", "2026-12-01T12:00:00.000Z");
  const outside = event("reconstruction.shown", "2026-11-28T11:59:59.999Z");

  const metrics = reconstructionMetrics([inside, outside], { windowDays: 7, now: NOW });

  assert.equal(metrics.shown, 1, "the window is inclusive at its start and nothing older");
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
    ...Array.from({ length: 5 }, (_, i) =>
      event("reconstruction.shown", new Date(NOW.getTime() - i * 60_000).toISOString()),
    ),
    event("reconstruction.accepted", "2026-12-05T11:00:00.000Z"),
  ];

  const metrics = reconstructionMetrics(events, { windowDays: 7, now: NOW });

  assert.equal(metrics.sample_size, 5);
  assert.equal(metrics.low_sample, true);
  assert.equal(metrics.accept_rate, 0.2);
  assert.match(metrics.bias_note, /样本不足，仅作方向参考/);
});

test("thirty shown is enough to drop the low-sample warning", () => {
  const events = Array.from({ length: 30 }, (_, i) =>
    event("reconstruction.shown", new Date(NOW.getTime() - i * 60_000).toISOString()),
  );

  const metrics = reconstructionMetrics(events, { windowDays: 7, now: NOW });

  assert.equal(metrics.low_sample, false);
  assert.doesNotMatch(metrics.bias_note, /样本不足/);
  assert.match(metrics.bias_note, /自选样本|self-selected/);
});

test("an edit records distance and an unrelated event is ignored", () => {
  const events = [
    event("reconstruction.shown", "2026-12-05T10:00:00.000Z"),
    event("reconstruction.edited", "2026-12-05T10:01:00.000Z", { diff_size: 12 }),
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
