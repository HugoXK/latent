import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { buildServer } from "../src/index.js";
import { Store } from "@latent/store";
import type { ConstraintState } from "@latent/core";

/**
 * #719 — the outcome route is the production producer of calibration pairs.
 * The ledger is owner-scoped, and an outcome contributes one pair per labelled
 * decision: the first answered variable's confidence in the persisted
 * `ConstraintState.variables` order (ADR 0107 §4).
 */

type App = ReturnType<typeof buildServer>;

const root = fileURLToPath(new URL("../../..", import.meta.url));

async function newIdea(app: App): Promise<string> {
  const fragment = await app.inject({
    method: "POST",
    url: "/v1/fragments",
    payload: { content: "A fragment for the calibration producer." },
  });
  assert.equal(fragment.statusCode, 201);
  const developed = await app.inject({
    method: "POST",
    url: "/v1/ideas",
    payload: { fragment_id: (fragment.json() as { id: string }).id },
  });
  assert.equal(developed.statusCode, 201);
  return (developed.json() as { idea: { id: string } }).idea.id;
}

function state(
  variables: ConstraintState["variables"],
): ConstraintState {
  return {
    version: 1,
    vertical: "igem",
    variables,
    unknowns: [],
    blocking_unknowns: [],
    schema_version: "1.0.0",
  };
}

function record(
  app: App,
  ideaId: string,
  payload: Record<string, unknown>,
  headers: Record<string, string> = {},
) {
  return app.inject({
    method: "POST",
    url: `/v1/ideas/${ideaId}/outcome`,
    payload,
    headers,
  });
}

test("a labelled outcome records one pair from the first answered variable and the CLI lists it for that owner (#719)", async () => {
  const dir = mkdtempSync(join(tmpdir(), "latent-calibration-producer-"));
  const dbPath = join(dir, "calibration.sqlite");
  const store = new Store(dbPath);
  const app = buildServer({ auth: "off", store });
  let ideaId: string;
  let outcomeId: string;
  try {
    try {
      ideaId = await newIdea(app);
      store.putConstraintState(
        ideaId,
        state({
          "lab.bsl": {
            value: 1,
            confidence: 0.8,
            source: "user",
            updated_at: "2026-12-01T00:00:00.000Z",
          },
          "budget.total": {
            value: 5000,
            confidence: 0.2,
            source: "user",
            updated_at: "2026-12-02T00:00:00.000Z",
          },
        }),
        "local",
      );

      const response = await record(app, ideaId, {
        decision: "tested",
        realised_success: true,
      });
      assert.equal(response.statusCode, 201);
      outcomeId = (response.json() as { id: string }).id;

      const pairs = store.listCalibrationRecords("local");
      assert.equal(
        pairs.length,
        1,
        "the idea's two answers collapse to one pair, not one pair per variable",
      );
      assert.equal(pairs[0]?.prediction.id, ideaId);
      assert.equal(
        pairs[0]?.prediction.confidence,
        0.8,
        "the first answered variable in persisted order supplies the confidence",
      );
      assert.deepEqual(pairs[0]?.outcome, { id: outcomeId, value: true });
      assert.ok(
        !Number.isNaN(Date.parse(pairs[0]?.recorded_at ?? "")),
        "the stored pair carries when it was recorded",
      );
      assert.deepEqual(
        store.listCalibrationRecords("second-owner"),
        [],
        "the ledger read is owner-scoped",
      );
    } finally {
      await app.close();
      store.close();
    }

    const cli = join(root, "apps/cli/src/index.ts");
    const run = (owner: string) =>
      spawnSync(
        process.execPath,
        ["--import", "tsx", cli, "eval", "calibration", "--json"],
        {
          cwd: root,
          env: {
            ...process.env,
            LATENT_DB_PATH: dbPath,
            LATENT_OWNER_ID: owner,
            LATENT_RECONSTRUCTOR: "template",
          },
          encoding: "utf8",
        },
      );

    const mine = run("local");
    assert.equal(mine.status, 0, mine.stderr);
    assert.equal(
      (JSON.parse(mine.stdout) as { n: number }).n,
      1,
      "`latent eval calibration` lists the pair the outcome route produced",
    );

    const other = run("second-owner");
    assert.equal(other.status, 0, other.stderr);
    assert.equal(
      (JSON.parse(other.stdout) as { n: number }).n,
      0,
      "a second owner cannot see the pair",
    );
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("an outcome without a label, state, or answered variables appends no pair (#719)", async () => {
  const store = new Store(":memory:");
  const app = buildServer({ auth: "off", store });
  try {
    const labelled = await newIdea(app);
    store.putConstraintState(
      labelled,
      state({
        "lab.bsl": { value: 1, confidence: 0.8, source: "user" },
      }),
      "local",
    );
    assert.equal(
      (await record(app, labelled, { decision: "tested" })).statusCode,
      201,
    );

    const noState = await newIdea(app);
    assert.equal(
      (await record(app, noState, {
        decision: "tested",
        realised_success: true,
      })).statusCode,
      201,
    );

    const empty = await newIdea(app);
    store.putConstraintState(empty, state({}), "local");
    assert.equal(
      (await record(app, empty, {
        decision: "tested",
        realised_success: true,
      })).statusCode,
      201,
    );

    assert.deepEqual(
      store.listCalibrationRecords("local"),
      [],
      "no label, no state or no answered variable must not invent a pair",
    );
  } finally {
    await app.close();
    store.close();
  }
});

test("a replay does not append a second pair, while a correction appends one for the same prediction (#719)", async () => {
  const store = new Store(":memory:");
  const app = buildServer({ auth: "off", store });
  try {
    const ideaId = await newIdea(app);
    store.putConstraintState(
      ideaId,
      state({
        "lab.bsl": { value: 1, confidence: 0.8, source: "user" },
      }),
      "local",
    );

    const headers = { "idempotency-key": "calibration-producer-key" };
    const first = await record(
      app,
      ideaId,
      { decision: "tested", realised_success: true },
      headers,
    );
    assert.equal(first.statusCode, 201);
    const outcomeId = (first.json() as { id: string }).id;

    const replay = await record(
      app,
      ideaId,
      { decision: "tested", realised_success: true },
      headers,
    );
    assert.equal(replay.statusCode, 201);
    assert.equal(
      String(replay.headers["idempotency-replayed"]),
      "true",
      "the retry is a replay before the producer runs",
    );
    assert.equal(store.listCalibrationRecords("local").length, 1);

    const correction = await record(app, ideaId, {
      decision: "shipped",
      realised_success: false,
      supersedes: outcomeId,
    });
    assert.equal(correction.statusCode, 201);
    const pairs = store.listCalibrationRecords("local");
    assert.equal(pairs.length, 2);
    assert.deepEqual(
      pairs.map((pair) => pair.prediction.id),
      [ideaId, ideaId],
      "both pairs use the idea id as the prediction key",
    );
    assert.deepEqual(
      pairs.map((pair) => pair.outcome.value),
      [true, false],
    );
  } finally {
    await app.close();
    store.close();
  }
});

test("a failed calibration append leaves no orphaned outcome and the same-key retry writes one pair (#743)", async () => {
  const store = new Store(":memory:");
  const app = buildServer({ auth: "off", store });
  try {
    const ideaId = await newIdea(app);
    store.putConstraintState(
      ideaId,
      state({
        "lab.bsl": { value: 1, confidence: 0.8, source: "user" },
      }),
      "local",
    );
    const headers = { "idempotency-key": "calibration-producer-failure-key" };
    const append = store.appendCalibrationRecord.bind(store);
    store.appendCalibrationRecord = () => {
      throw new Error("calibration append failed");
    };

    const failed = await record(
      app,
      ideaId,
      { decision: "tested", realised_success: true },
      headers,
    );
    assert.equal(failed.statusCode, 500);
    assert.deepEqual(
      store.listOutcomes("local"),
      [],
      "the outcome written before the failed pair is rolled back",
    );
    assert.deepEqual(store.listCalibrationRecords("local"), []);

    store.appendCalibrationRecord = append;
    const retry = await record(
      app,
      ideaId,
      { decision: "tested", realised_success: true },
      headers,
    );
    assert.equal(retry.statusCode, 201);
    assert.equal(store.listOutcomes("local").length, 1);
    assert.equal(store.listCalibrationRecords("local").length, 1);
  } finally {
    await app.close();
    store.close();
  }
});
