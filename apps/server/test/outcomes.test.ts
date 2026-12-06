import test from "node:test";
import assert from "node:assert/strict";
import { buildServer } from "../src/index.js";
import { Store } from "@latent/store";

/**
 * #262 — `GET /v1/priors`, `GET /v1/calibration` and `POST`/`GET
 * `/v1/ideas/{id}/outcome`, the four operations `#134` trimmed and the tree can
 * now serve. The outcome table is append-only, so the tests pin the two things a
 * reader relies on: a retry with the same `Idempotency-Key` does not become a
 * second row, and a correction is a new row naming the one it supersedes.
 */

type App = ReturnType<typeof buildServer>;

async function server(): Promise<{ app: App; store: Store }> {
  const store = new Store(":memory:");
  return { app: buildServer({ store }), store };
}

async function newIdea(app: App): Promise<string> {
  const fragment = await app.inject({
    method: "POST",
    url: "/v1/fragments",
    payload: { content: "A fragment for the outcome routes." },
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

test("an outcome is minted, defaulted and listed back oldest first", async () => {
  const { app } = await server();
  const ideaId = await newIdea(app);

  const first = await record(app, ideaId, {
    decision: "tested",
    decided_at: "2026-11-01T00:00:00.000Z",
    realised_success: true,
    notes: "Pilot showed a 6x dynamic range",
  });
  assert.equal(first.statusCode, 201);
  const outcome = first.json() as {
    id: string;
    idea_id: string;
    decision: string;
    schema_version: string;
  };
  assert.match(outcome.id, /^out_[a-z0-9]{8,}$/);
  assert.equal(outcome.idea_id, ideaId);
  assert.equal(outcome.schema_version, "1.0.0");

  const second = await record(app, ideaId, { decision: "approved" });
  assert.equal(second.statusCode, 201);
  const secondBody = second.json() as { id: string; decided_at: string };
  assert.ok(!Number.isNaN(Date.parse(secondBody.decided_at)), "decided_at defaults to now");

  const listed = await app.inject({ method: "GET", url: `/v1/ideas/${ideaId}/outcome` });
  assert.equal(listed.statusCode, 200);
  assert.deepEqual(
    (listed.json() as { outcomes: Array<{ id: string }> }).outcomes.map((entry) => entry.id),
    [outcome.id, secondBody.id],
  );
});

test("a retried POST with the same key replays instead of appending", async () => {
  const { app } = await server();
  const ideaId = await newIdea(app);
  const payload = { decision: "tested", realised_success: false };
  const headers = { "idempotency-key": "outcome-key-a" };

  const first = await record(app, ideaId, payload, headers);
  assert.equal(first.statusCode, 201);
  const replay = await record(app, ideaId, payload, headers);
  assert.equal(replay.statusCode, 201);
  assert.equal(String(replay.headers["idempotency-replayed"]), "true");
  assert.equal((replay.json() as { id: string }).id, (first.json() as { id: string }).id);

  const listed = await app.inject({ method: "GET", url: `/v1/ideas/${ideaId}/outcome` });
  assert.equal((listed.json() as { outcomes: unknown[] }).outcomes.length, 1);
});

test("an invalid outcome is refused by name and not stored", async () => {
  const { app, store } = await server();
  const ideaId = await newIdea(app);

  for (const payload of [
    { decision: "maybe" },
    { decision: "tested", decided_at: "yesterday" },
    { decision: "tested", notes: "" },
    { decision: "tested", realised_success: "yes" },
  ]) {
    const response = await record(app, ideaId, payload);
    assert.equal(response.statusCode, 400, JSON.stringify(payload));
    assert.equal((response.json() as { error: { code: string } }).error.code, "INVALID_OUTCOME");
  }
  assert.equal(store.listOutcomes().length, 0);
});

test("a correction must name an existing outcome of the same idea", async () => {
  const { app } = await server();
  const ideaId = await newIdea(app);
  const foreign = await record(app, await newIdea(app), { decision: "tested" });
  assert.equal(foreign.statusCode, 201);

  const unknown = await record(app, ideaId, { decision: "shipped", supersedes: "out_missing0000" });
  assert.equal(unknown.statusCode, 400);
  assert.match((unknown.json() as { error: { message: string } }).error.message, /does not exist/);

  const crossIdea = await record(app, ideaId, {
    decision: "shipped",
    supersedes: (foreign.json() as { id: string }).id,
  });
  assert.equal(crossIdea.statusCode, 400);
  assert.match(
    (crossIdea.json() as { error: { message: string } }).error.message,
    /supersedes must name an outcome of idea/,
  );

  for (const response of [
    await app.inject({ method: "GET", url: "/v1/ideas/idea_doesnotexist/outcome" }),
    await record(app, "idea_doesnotexist", { decision: "tested" }),
  ]) {
    assert.equal(response.statusCode, 404, "an unknown idea is a 404 on both routes");
  }
});

test("priors are pooled per vertical question and start uniform", async () => {
  const { app } = await server();
  await record(app, await newIdea(app), { decision: "tested", realised_success: true });

  const response = await app.inject({ method: "GET", url: "/v1/priors" });
  assert.equal(response.statusCode, 200);
  const priors = (response.json() as {
    priors: Array<{ id: string; variable: string; sample_count: number; source: string }>;
  }).priors;
  assert.ok(priors.length > 0, "the vertical declares questions, so priors are not empty");
  for (const prior of priors) {
    assert.equal(typeof prior.variable, "string");
    assert.equal(prior.sample_count, 0, "an outcome with no answered variable is not evidence");
    assert.equal(prior.source, "uniform");
  }
});

test("calibration reports its counts and refuses an impossible bin count", async () => {
  const { app } = await server();
  await record(app, await newIdea(app), { decision: "tested", realised_success: true });

  const response = await app.inject({ method: "GET", url: "/v1/calibration" });
  assert.equal(response.statusCode, 200);
  const report = response.json() as { n: number; bins: unknown[] };
  assert.equal(report.n, 0);
  assert.deepEqual(report.bins, [], "no counted record means no bin to report");

  for (const bins of ["1", "21", "many"]) {
    const refused = await app.inject({ method: "GET", url: `/v1/calibration?bins=${bins}` });
    assert.equal(refused.statusCode, 400, `bins=${bins} must be refused`);
    assert.equal((refused.json() as { error: { code: string } }).error.code, "INVALID_BINS");
  }
  assert.equal((await app.inject({ method: "GET", url: "/v1/calibration?bins=5" })).statusCode, 200);
});
