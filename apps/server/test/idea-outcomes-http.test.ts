import test from "node:test";
import assert from "node:assert/strict";
import { buildServer } from "../src/index.js";
import { Store } from "@latent/store";

/**
 * #203 AC1/AC5: park, kill and revive are reachable over HTTP, and the refusal
 * statuses are the state machine's own — 409 for an illegal edge, 403 for a
 * model that tries to park or kill.
 */

const HUMAN = { id: "user_owner", kind: "human" as const };
const MODEL = { id: "model_reconstructor", kind: "agent" as const };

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
    assert.equal(store.getIdea(id, "local")?.status, "parked");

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
    assert.equal(store.getIdea(id, "local")?.status, "developed");
  } finally {
    await app.close();
    store.close();
  }
});
