import test from "node:test";
import assert from "node:assert/strict";
import { buildServer } from "../src/index.js";
import { Store } from "@latent/store";

/**
 * #775: a suggestion is a child of an idea, so the HTTP layer must resolve the
 * parent idea under the caller's owner before proposing, listing, deciding or
 * editing. A foreign or missing parent is the documented 404, never a write.
 */

const AT = "2026-12-29T00:00:00.000Z";
const LOCAL = "local";
const OTHER = "other-owner";
const MODEL = { id: "model_reconstructor", kind: "agent" as const };
const HUMAN = { id: "user_owner", kind: "human" as const };

function putIdea(store: Store, id: string, ownerId: string): void {
  store.putIdea(
    {
      id,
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
    ownerId,
  );
}

function putSuggestion(store: Store, id: string, ideaId: string): void {
  store.putSuggestion({
    id,
    idea_id: ideaId,
    kind: "hypothesis",
    payload: { title: "Cheaper sensor" },
    status: "proposed",
    proposed_by: MODEL.id,
    decided_by: null,
    decided_at: null,
    created_at: AT,
    updated_at: AT,
  });
}

function notFound(response: { statusCode: number; json: () => unknown }): void {
  assert.equal(response.statusCode, 404);
  assert.equal(
    (response.json() as { error: { code: string } }).error.code,
    "NOT_FOUND",
  );
}

test("#775 POST refuses an unknown idea and persists neither suggestion nor event", async () => {
  const store = new Store(":memory:");
  const app = buildServer({ auth: "off", store });
  try {
    const suggestionCount = store.listSuggestions().length;
    const events = store.listEvents(LOCAL);
    const res = await app.inject({
      method: "POST",
      url: "/v1/ideas/idea_missing01/suggestions",
      payload: { kind: "hypothesis", payload: { title: "x" }, principal: MODEL },
    });
    notFound(res);
    assert.equal(store.listSuggestions().length, suggestionCount);
    assert.deepEqual(store.listEvents(LOCAL), events);
  } finally {
    await app.close();
    store.close();
  }
});

test("#775 POST and GET refuse another owner's idea", async () => {
  const store = new Store(":memory:");
  putIdea(store, "idea_foreign01", OTHER);
  putIdea(store, "idea_ownidea01", LOCAL);
  const app = buildServer({ auth: "off", store });
  try {
    const before = store.listEvents(LOCAL);
    const posted = await app.inject({
      method: "POST",
      url: "/v1/ideas/idea_foreign01/suggestions",
      payload: { kind: "hypothesis", payload: { title: "x" }, principal: MODEL },
    });
    notFound(posted);
    assert.equal(store.listSuggestions().length, 0);
    assert.deepEqual(store.listEvents(LOCAL), before);

    const foreignList = await app.inject({
      method: "GET",
      url: "/v1/ideas/idea_foreign01/suggestions",
    });
    notFound(foreignList);

    const ownList = await app.inject({
      method: "GET",
      url: "/v1/ideas/idea_ownidea01/suggestions",
    });
    assert.equal(ownList.statusCode, 200);
    assert.deepEqual((ownList.json() as { suggestions: unknown[] }).suggestions, []);
  } finally {
    await app.close();
    store.close();
  }
});

test("#775 GET refuses an unknown idea", async () => {
  const store = new Store(":memory:");
  const app = buildServer({ auth: "off", store });
  try {
    const res = await app.inject({
      method: "GET",
      url: "/v1/ideas/idea_missing01/suggestions",
    });
    notFound(res);
  } finally {
    await app.close();
    store.close();
  }
});

test("#775 decide and edit refuse a rehydrated foreign or parentless suggestion", async () => {
  const store = new Store(":memory:");
  putIdea(store, "idea_foreign01", OTHER);
  putSuggestion(store, "sug_foreign", "idea_foreign01");
  putSuggestion(store, "sug_parentless", "idea_missing01");
  const app = buildServer({ auth: "off", store });
  try {
    const before = store.listEvents(LOCAL);
    for (const id of ["sug_foreign", "sug_parentless"]) {
      const decided = await app.inject({
        method: "POST",
        url: `/v1/suggestions/${id}/decide`,
        payload: { decision: "accepted", principal: HUMAN },
      });
      notFound(decided);
      const edited = await app.inject({
        method: "POST",
        url: `/v1/suggestions/${id}/edit`,
        payload: { payload: { title: "changed" }, principal: HUMAN },
      });
      notFound(edited);
      const stored = store.getSuggestion(id);
      assert.equal(stored?.status, "proposed");
      assert.deepEqual(stored?.payload, { title: "Cheaper sensor" });
    }
    assert.deepEqual(store.listEvents(LOCAL), before);
  } finally {
    await app.close();
    store.close();
  }
});

test("#775 an own idea's propose, list, decide and edit flow still works", async () => {
  const store = new Store(":memory:");
  putIdea(store, "idea_ownidea01", LOCAL);
  const app = buildServer({ auth: "off", store });
  try {
    const proposed = await app.inject({
      method: "POST",
      url: "/v1/ideas/idea_ownidea01/suggestions",
      payload: { kind: "hypothesis", payload: { title: "Cheaper sensor" }, principal: MODEL },
    });
    assert.equal(proposed.statusCode, 201);
    const id = (proposed.json() as { suggestion: { id: string } }).suggestion.id;

    const listed = await app.inject({ method: "GET", url: "/v1/ideas/idea_ownidea01/suggestions" });
    assert.equal(listed.statusCode, 200);
    assert.deepEqual(
      (listed.json() as { suggestions: { id: string }[] }).suggestions.map((item) => item.id),
      [id],
    );

    const decided = await app.inject({
      method: "POST",
      url: `/v1/suggestions/${id}/decide`,
      payload: { decision: "accepted", principal: HUMAN },
    });
    assert.equal(decided.statusCode, 200);
    assert.equal(store.getSuggestion(id)?.status, "accepted");
  } finally {
    await app.close();
    store.close();
  }
});
