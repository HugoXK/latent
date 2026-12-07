import assert from "node:assert/strict";
import test from "node:test";

import {
  ReconstructionWindowError,
  reconstructionMetrics,
} from "../src/index.js";

const NOW = new Date("2026-12-06T12:00:00.000Z");
const DAY_MS = 24 * 60 * 60 * 1000;

function shown(ideaId: string, at: string) {
  return {
    id: `evt_${ideaId}`,
    type: "reconstruction.shown",
    at,
    subject: ideaId,
    data: { idea_id: ideaId, variants: ["conservative"] },
  };
}

/** One showing, `days` before `NOW`, so the edge cases are exact. */
function showingDaysAgo(days: number) {
  return shown("idea_1", new Date(NOW.getTime() - days * DAY_MS).toISOString());
}

test("windowDays: NaN is refused and named", () => {
  assert.throws(
    () => reconstructionMetrics([], { windowDays: Number.NaN, now: NOW }),
    (error: unknown) => {
      assert.ok(error instanceof ReconstructionWindowError);
      assert.equal((error as Error).name, "ReconstructionWindowError");
      assert.match((error as Error).message, /NaN/);
      return true;
    },
  );
});

test("a present but invalid now is refused and named", () => {
  assert.throws(
    () => reconstructionMetrics([], { windowDays: 7, now: new Date(Number.NaN) }),
    (error: unknown) => {
      assert.ok(error instanceof ReconstructionWindowError);
      assert.match((error as Error).message, /Invalid Date/);
      return true;
    },
  );
});

test("a fractional windowDays is refused and named", () => {
  assert.throws(
    () => reconstructionMetrics([], { windowDays: 1.5, now: NOW }),
    /1\.5/,
  );
});

test("1e308 is refused: the product overflows to -Infinity", () => {
  assert.throws(
    () => reconstructionMetrics([], { windowDays: 1e308, now: NOW }),
    /1e\+308/,
  );
});

test("the lower edge stays inclusive and unchanged", () => {
  const event = showingDaysAgo(400);
  assert.equal(reconstructionMetrics([event], { windowDays: 399, now: NOW }).shown, 0);
  assert.equal(reconstructionMetrics([event], { windowDays: 400, now: NOW }).shown, 1);
  assert.equal(reconstructionMetrics([event], { windowDays: 401, now: NOW }).shown, 1);
});

test("valid windows still read, and an absent now still works", () => {
  for (const windowDays of [1, 7, 30, 365]) {
    assert.equal(
      reconstructionMetrics([], { windowDays, now: NOW }).shown,
      0,
    );
  }
  assert.equal(reconstructionMetrics([], { windowDays: 7 }).shown, 0);
});
