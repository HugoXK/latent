import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { buildServer } from "../src/index.js";
import { Store } from "@latent/store";

/**
 * #201 AC5: the HTTP surface answers with the state machine's own refusals 鈥? * 403 for a model that tries to decide, 409 for an illegal edge, 404 for an
 * unknown id 鈥?and the decision is persisted, not just returned.
 */

const MODEL = { id: "model_reconstructor", kind: "agent" as const };
const HUMAN = { id: "user_owner", kind: "human" as const };
const IDEA = "idea_arsenic01";

/** #775: the suggestion routes now require an idea the deployment owns. */
function seedIdea(store: Store): void {
  store.putIdea(
    {
      id: IDEA,
      version: 1,
      title: "soil arsenic reporter",
      one_liner: "A whole-cell reporter for arsenic in soil.",
      status: "developed",
      hypotheses: [
        {
          id: "hyp_00000001",
          variant: "conservative",
          statement: "A whole-cell arsenic reporter with a low-copy plasmid.",
          confidence: 0.4,
          confidence_basis: "C",
        },
      ],
      assumptions: [],
      claims: [],
      schema_version: "1.0.0",
    },
    "local",
  );
}

function ownStore(): Store {
  const store = new Store(":memory:");
  seedIdea(store);
  return store;
}

async function propose(app: ReturnType<typeof buildServer>) {
  const res = await app.inject({
    method: "POST",
    url: `/v1/ideas/${IDEA}/suggestions`,
    payload: { kind: "hypothesis", payload: { title: "Cheaper sensor" }, principal: MODEL },
  });
  assert.equal(res.statusCode, 201);
  return (res.json() as { suggestion: { id: string } }).suggestion;
}

test("a model proposes over HTTP and the row is stored", async () => {
  const store = ownStore();
  const app = buildServer({ auth: "off", store });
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
  const store = ownStore();
  const app = buildServer({ auth: "off", store });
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
  const store = ownStore();
  const app = buildServer({ auth: "off", store });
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
  const store = ownStore();
  const app = buildServer({ auth: "off", store });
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
  const store = ownStore();
  const app = buildServer({ auth: "off", store });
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
  const store = ownStore();
  const app = buildServer({ auth: "off", store });
  try {
    const res = await app.inject({
      method: "POST",
      url: `/v1/ideas/${IDEA}/suggestions`,
      payload: { kind: "hypothesis", payload: { title: "x" }, principal: { kind: "robot" } },
    });
    assert.equal(res.statusCode, 400);
    assert.equal((res.json() as { error: { code: string } }).error.code, "INVALID_PRINCIPAL");
  } finally {
    await app.close();
    store.close();
  }
});

test("suggestions survive a server restart over one database file (#447 finding 1)", async () => {
  const dir = mkdtempSync(join(tmpdir(), "latent-suggestions-"));
  const path = join(dir, "store.sqlite");
  const first = new Store(path);
  seedIdea(first);
  const app1 = buildServer({ auth: "off", store: first });
  const suggestion = await propose(app1);
  await app1.close();
  first.close();

  const second = new Store(path);
  const app2 = buildServer({ auth: "off", store: second });
  try {
    const list = await app2.inject({
      method: "GET",
      url: `/v1/ideas/${IDEA}/suggestions`,
    });
    assert.equal(list.statusCode, 200);
    assert.deepEqual(
      (list.json() as { suggestions: { id: string }[] }).suggestions.map((row) => row.id),
      [suggestion.id],
      "the restart reads the row the first process wrote",
    );

    const decided = await app2.inject({
      method: "POST",
      url: `/v1/suggestions/${suggestion.id}/decide`,
      payload: { decision: "accepted", principal: HUMAN },
    });
    assert.equal(decided.statusCode, 200);
    assert.equal(second.getSuggestion(suggestion.id)?.status, "accepted");
  } finally {
    await app2.close();
    second.close();
    rmSync(dir, { recursive: true, force: true });
  }
});
