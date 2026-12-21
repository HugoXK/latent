import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { calibration, calibrationFromPairs } from "@latent/core";
import type { CalibrationPair } from "@latent/core";
import { SCHEMA_VERSION, Store, StoreCalibrator } from "../src/index.js";

/**
 * #710: the durable calibration ledger is a new append-only, owner-scoped
 * table. The first red test is the shape the store creates on open; the later
 * tests in this file cover the record/read round-trip, both owners' views and
 * the report parity with a file of the same pairs.
 */

const dir = mkdtempSync(join(tmpdir(), "latent-calibration-"));
test.after(() => {
  rmSync(dir, { recursive: true, force: true });
});

const fixturePairs = JSON.parse(
  readFileSync(new URL("./fixtures/calibration-pairs.json", import.meta.url), "utf8"),
) as CalibrationPair[];

test("opening a store creates the owner-scoped calibration_records table", () => {
  const path = join(dir, "created.sqlite");
  new Store(path).close();

  const db = new DatabaseSync(path);
  try {
    const table = db
      .prepare(
        "SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'calibration_records'",
      )
      .get();
    assert.notEqual(table, undefined, "calibration_records is created on open");

    const columns = db.prepare("PRAGMA table_info(calibration_records)").all() as Array<{
      name: string;
      notnull: number;
      dflt_value: string | null;
    }>;
    const owner = columns.find((column) => column.name === "owner_id");
    assert.notEqual(owner, undefined, "calibration_records carries owner_id");
    assert.equal(owner?.notnull, 1, "owner_id must not be null");
    assert.equal(
      owner?.dflt_value,
      null,
      "a new owner-scoped table has no implicit local owner",
    );

    const version = db.prepare("PRAGMA user_version").get() as { user_version: number };
    assert.equal(Number(version.user_version), SCHEMA_VERSION);
  } finally {
    db.close();
  }
});

test("StoreCalibrator records a pair that the owner reads back", async () => {
  const store = new Store(":memory:");
  const calibrator = new StoreCalibrator(
    store,
    "owner_a",
    () => new Date("2026-12-01T00:00:00.000Z"),
  );

  await calibrator.record(
    { id: "idea_a", confidence: 0.7 },
    { id: "outcome_a", value: true },
  );

  assert.deepEqual(store.listCalibrationRecords("owner_a"), [
    {
      prediction: { id: "idea_a", confidence: 0.7 },
      outcome: { id: "outcome_a", value: true },
      recorded_at: "2026-12-01T00:00:00.000Z",
    },
  ]);
});

test("another owner cannot read a calibration record", async () => {
  const store = new Store(":memory:");
  await new StoreCalibrator(
    store,
    "owner_a",
    () => new Date("2026-12-01T00:00:00.000Z"),
  ).record({ id: "idea_a", confidence: 0.7 }, { id: "outcome_a", value: true });
  await new StoreCalibrator(
    store,
    "owner_b",
    () => new Date("2026-12-02T00:00:00.000Z"),
  ).record({ id: "idea_b", confidence: 0.6 }, { id: "outcome_b", value: false });

  assert.deepEqual(
    store.listCalibrationRecords("owner_a").map((pair) => pair.prediction.id),
    ["idea_a"],
  );
  assert.deepEqual(
    store.listCalibrationRecords("owner_b").map((pair) => pair.prediction.id),
    ["idea_b"],
  );
  assert.deepEqual(store.listCalibrationRecords("owner_c"), []);
  assert.throws(() => store.listCalibrationRecords(""), /OWNER_REQUIRED/);
  await assert.rejects(
    new StoreCalibrator(store, " ").record(
      { id: "idea_c", confidence: 0.5 },
      { id: "outcome_c", value: true },
    ),
    /OWNER_REQUIRED/,
  );
});

test("a correction is appended and calibration keeps the first decision", async () => {
  const store = new Store(":memory:");
  const times = ["2026-12-02T00:00:00.000Z", "2026-12-01T00:00:00.000Z"];
  let index = 0;
  const calibrator = new StoreCalibrator(store, "owner_a", () => new Date(times[index++]!));

  await calibrator.record(
    { id: "idea_a", confidence: 0.8 },
    { id: "outcome_late", value: false },
  );
  await calibrator.record(
    { id: "idea_a", confidence: 0.8 },
    { id: "outcome_early", value: true },
  );

  const rows = store.listCalibrationRecords("owner_a");
  assert.deepEqual(
    rows.map((pair) => [pair.outcome.id, pair.recorded_at]),
    [
      ["outcome_early", "2026-12-01T00:00:00.000Z"],
      ["outcome_late", "2026-12-02T00:00:00.000Z"],
    ],
  );
  const report = calibrationFromPairs(rows);
  assert.equal(report.n, 1);
  assert.equal(report.brier, 0.04);
});

test("the report from stored rows matches the report from the same pairs in a file", async () => {
  const store = new Store(":memory:");
  let index = 0;
  const calibrator = new StoreCalibrator(
    store,
    "owner_a",
    () => new Date(fixturePairs[index++]!.recorded_at),
  );
  for (const pair of fixturePairs) {
    await calibrator.record(pair.prediction, pair.outcome);
  }

  const stored = store.listCalibrationRecords("owner_a");
  assert.equal(stored.length, fixturePairs.length, "append-only: every record is a row");

  const fileReport = calibration(
    fixturePairs.map((pair) => ({
      idea_id: pair.prediction.id,
      confidence: pair.prediction.confidence,
      success: pair.outcome.value,
      decided_at: pair.recorded_at,
    })),
  );
  assert.deepEqual(calibrationFromPairs(stored), fileReport);
  assert.deepEqual(calibrationFromPairs(fixturePairs), fileReport);
});
