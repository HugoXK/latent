import test from "node:test";
import assert from "node:assert/strict";
import { buildServer } from "../src/index.js";
import { Store } from "@latent/store";
import { assertValid } from "@latent/core";


/**
 * #203 AC1/AC5: park, kill and revive are reachable over HTTP, and the refusal
 * statuses are the state machine's own — 409 for an illegal edge, 403 for a
 * model that tries to park or kill.
 */

const HUMAN = { id: "user_owner", kind: "human" as const };
const MODEL = { id: "model_reconstructor", kind: "model" as const };

/** Capture a fragment and develop it, so the verb has a real idea to move. */
async function seedIdea(app: ReturnType<typeof buildServer>): Promise<string> {
  const captured = await app.inject({
    method: "POST",
    url: "/v1/fragments",
    payload: { content: "a cheaper way to read arsenic in water" },
  });
  assert.equal(captured.statusCode, 201);
  const fragment = captured.json() as { id: string };
  const developed = await app.inject({
    method: "POST",
    url: "/v1/ideas",
    payload: { fragment_id: fragment.id },
  });
  assert.equal(developed.statusCode, 201, developed.body);
  return (developed.json() as { idea: { id: string } }).idea.id;
}

test("park then revive over HTTP returns to the previous status", async () => {
  const store = new Store(":memory:");
  const app = buildServer({ auth: "off", store });
  const id = await seedIdea(app);
  try {
    const parked = await app.inject({
      method: "POST",
      url: `/v1/ideas/${id}/park`,
      payload: { reason: "waiting for the iGEM season", principal: HUMAN },
    });
    assert.equal(parked.statusCode, 200);
    assert.deepEqual(parked.json(), { id, status: "parked" });
    assert.equal(store.getIdea(id)?.status, "parked");

    const revived = await app.inject({
      method: "POST",
      url: `/v1/ideas/${id}/revive`,
      payload: { principal: HUMAN },
    });
    assert.equal(revived.statusCode, 200);
    assert.deepEqual(revived.json(), { id, status: "developed" });
  } finally {
    await app.close();
    store.close();
  }
});

test("parking a killed idea is a 409, and a model may not kill at all", async () => {
  const store = new Store(":memory:");
  const app = buildServer({ auth: "off", store });
  const id = await seedIdea(app);
  try {
    const killed = await app.inject({
      method: "POST",
      url: `/v1/ideas/${id}/kill`,
      payload: { reason: "the premise no longer holds", principal: HUMAN },
    });
    assert.equal(killed.statusCode, 200);
    assert.deepEqual(killed.json(), { id, status: "killed" });

    const again = await app.inject({
      method: "POST",
      url: `/v1/ideas/${id}/park`,
      payload: { reason: "second thoughts", principal: HUMAN },
    });
    assert.equal(again.statusCode, 409);
    assert.equal(
      (again.json() as { error: { code: string } }).error.code,
      "IDEA_INVALID_TRANSITION",
    );

    const model = await app.inject({
      method: "POST",
      url: `/v1/ideas/${id}/kill`,
      payload: { reason: "the model decided", principal: MODEL },
    });
    assert.equal(model.statusCode, 403);
    assert.equal((model.json() as { error: { code: string } }).error.code, "HUMAN_REQUIRED");
  } finally {
    await app.close();
    store.close();
  }
});

test("a missing reason is a 400, not a transition", async () => {
  const store = new Store(":memory:");
  const app = buildServer({ auth: "off", store });
  const id = await seedIdea(app);
  try {
    const res = await app.inject({
      method: "POST",
      url: `/v1/ideas/${id}/park`,
      payload: { reason: "  ", principal: HUMAN },
    });
    assert.equal(res.statusCode, 400);
    assert.equal((res.json() as { error: { code: string } }).error.code, "INVALID_REASON");
    assert.equal(store.getIdea(id)?.status, "developed");
  } finally {
    await app.close();
    store.close();
  }
});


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
  return { app: buildServer({ auth: "off", store }), store };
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

  // An explicit offset is ISO 8601 and the schema accepts it, so fixing the lax
  // strings must not narrow the field to `Z`-only values.
  const offset = await record(app, ideaId, {
    decision: "tested",
    decided_at: "2026-12-06T17:00:00+02:00",
  });
  assert.equal(offset.statusCode, 201);
  const offsetBody = offset.json() as { id: string; decided_at: string };
  assert.equal(offsetBody.decided_at, "2026-12-06T17:00:00+02:00");

  const listed = await app.inject({ method: "GET", url: `/v1/ideas/${ideaId}/outcome` });
  assert.equal(listed.statusCode, 200);
  assert.deepEqual(
    (listed.json() as { outcomes: Array<{ id: string }> }).outcomes.map((entry) => entry.id),
    [outcome.id, offsetBody.id, secondBody.id],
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
    // `Date.parse` accepts the first two; the last is a day that does not exist.
    { decision: "tested", decided_at: "2026-12-06 17:00" },
    { decision: "tested", decided_at: "Dec 6 2026 17:00" },
    { decision: "tested", decided_at: "2026-13-01T00:00:00Z" },
    { decision: "tested", decided_at: "2026-02-30T00:00:00Z" },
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

test("a store schema refusal is a 400, not a 500", async () => {
  const { app } = await server();
  // #494 R1: fix the class, not the instance. Any handler that lets a client
  // field reach `assertValid` must surface the refusal as the caller's mistake;
  // the probe throws the same error the store raises, with no route of its own.
  app.get("/__schema_probe", async () => {
    assertValid("outcome", {
      id: "out_schemaprobe",
      idea_id: "idea_schemaprobe",
      decision: "tested",
      decided_at: "2026-12-06 17:00",
    });
    return { ok: true };
  });
  const res = await app.inject({ method: "GET", url: "/__schema_probe" });
  assert.equal(res.statusCode, 400);
  const body = res.json() as { error: { code: string; message: string } };
  assert.equal(body.error.code, "SCHEMA_INVALID");
  assert.match(body.error.message, /decided_at/);
});
