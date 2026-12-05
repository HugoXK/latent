import test from "node:test";
import assert from "node:assert/strict";
import { buildServer } from "../src/index.js";
import { Store } from "@latent/store";

/**
 * #201 AC5: the HTTP surface answers with the state machine's own refusals —
 * 403 for a model that tries to decide, 409 for an illegal edge, 404 for an
 * unknown id — and the decision is persisted, not just returned.
 */

const MODEL = { id: "model_reconstructor", kind: "model" as const };
const HUMAN = { id: "user_owner", kind: "human" as const };

async function propose(app: ReturnType<typeof buildServer>) {
  const res = await app.inject({
    method: "POST",
    url: "/v1/ideas/idea_arsenic/suggestions",
    payload: { kind: "hypothesis", payload: { title: "Cheaper sensor" }, principal: MODEL },
  });
  assert.equal(res.statusCode, 201);
  return (res.json() as { suggestion: { id: string } }).suggestion;
}

test("a restarted server still lists the suggestions it stored", async () => {
  const store = new Store(":memory:");
  const first = buildServer({ store });
  const suggestion = await propose(first);
  await first.close();
  const second = buildServer({ store });
  try {
    const res = await second.inject({ method: "GET", url: "/v1/ideas/idea_arsenic/suggestions" });
    const listed = (res.json() as { suggestions: Array<{ id: string }> }).suggestions;
    assert.deepEqual(listed.map((row) => row.id), [suggestion.id]);
  } finally {
    await second.close();
    store.close();
  }
});

test("a model proposes over HTTP and the row is stored", async () => {
  const store = new Store(":memory:");
  const app = buildServer({ store });
  try {
    const suggestion = await propose(app);
    assert.match(suggestion.id, /^sug_/);
    assert.equal(store.getSuggestion(suggestion.id)?.status, "proposed");
    assert.equal(store.getSuggestion(suggestion.id)?.proposed_by, MODEL.id);
  } finally {
    await app.close();
    store.close();
  }
});

test("a model cannot accept over HTTP, and nothing is written", async () => {
  const store = new Store(":memory:");
  const app = buildServer({ store });
  try {
    const suggestion = await propose(app);
    const res = await app.inject({
      method: "POST",
      url: `/v1/suggestions/${suggestion.id}/decide`,
      payload: { decision: "accepted", principal: MODEL },
    });
    assert.equal(res.statusCode, 403);
    assert.equal((res.json() as { error: { code: string } }).error.code, "HUMAN_REQUIRED");
    assert.equal(store.getSuggestion(suggestion.id)?.status, "proposed");
  } finally {
    await app.close();
    store.close();
  }
});

test("a human accepts, the row records who and when", async () => {
  const store = new Store(":memory:");
  const app = buildServer({ store });
  try {
    const suggestion = await propose(app);
    const res = await app.inject({
      method: "POST",
      url: `/v1/suggestions/${suggestion.id}/decide`,
      payload: { decision: "accepted", principal: HUMAN },
    });
    assert.equal(res.statusCode, 200);
    const stored = store.getSuggestion(suggestion.id);
    assert.equal(stored?.status, "accepted");
    assert.equal(stored?.decided_by, HUMAN.id);
    assert.ok(stored?.decided_at);
  } finally {
    await app.close();
    store.close();
  }
});

test("an illegal edge is 409 and an unknown id is 404", async () => {
  const store = new Store(":memory:");
  const app = buildServer({ store });
  try {
    const suggestion = await propose(app);
    await app.inject({
      method: "POST",
      url: `/v1/suggestions/${suggestion.id}/decide`,
      payload: { decision: "rejected", principal: HUMAN },
    });
    const illegal = await app.inject({
      method: "POST",
      url: `/v1/suggestions/${suggestion.id}/decide`,
      payload: { decision: "accepted", principal: HUMAN },
    });
    assert.equal(illegal.statusCode, 409);
    assert.equal(
      (illegal.json() as { error: { code: string } }).error.code,
      "SUGGESTION_INVALID_TRANSITION",
    );
    const missing = await app.inject({
      method: "POST",
      url: "/v1/suggestions/sug_missing/decide",
      payload: { decision: "accepted", principal: HUMAN },
    });
    assert.equal(missing.statusCode, 404);
  } finally {
    await app.close();
    store.close();
  }
});

test("an edit returns the diff, and a no-op edit is 409", async () => {
  const store = new Store(":memory:");
  const app = buildServer({ store });
  try {
    const suggestion = await propose(app);
    const edited = await app.inject({
      method: "POST",
      url: `/v1/suggestions/${suggestion.id}/edit`,
      payload: { payload: { title: "Better sensor" }, principal: HUMAN },
    });
    assert.equal(edited.statusCode, 200);
    const body = edited.json() as { suggestion: { edit_diff: Record<string, unknown> } };
    assert.deepEqual(body.suggestion.edit_diff, {
      title: { from: "Cheaper sensor", to: "Better sensor" },
    });
    const noop = await app.inject({
      method: "POST",
      url: `/v1/suggestions/${suggestion.id}/edit`,
      payload: { payload: { title: "Better sensor" }, principal: HUMAN },
    });
    assert.equal(noop.statusCode, 409);
    assert.equal((noop.json() as { error: { code: string } }).error.code, "SUGGESTION_NO_CHANGE");
  } finally {
    await app.close();
    store.close();
  }
});

test("a malformed principal is a 400, not a 500", async () => {
  const store = new Store(":memory:");
  const app = buildServer({ store });
  try {
    const res = await app.inject({
      method: "POST",
      url: "/v1/ideas/idea_arsenic/suggestions",
      payload: { kind: "hypothesis", payload: { title: "x" }, principal: { kind: "robot" } },
    });
    assert.equal(res.statusCode, 400);
    assert.equal((res.json() as { error: { code: string } }).error.code, "INVALID_PRINCIPAL");
  } finally {
    await app.close();
    store.close();
  }
});
