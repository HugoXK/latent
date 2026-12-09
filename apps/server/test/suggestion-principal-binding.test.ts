import test from "node:test";
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { buildServer } from "../src/index.js";
import { Store } from "@latent/store";

/**
 * `#581` — the bearer token is the identity for suggestion writes.
 *
 * Before this file the decide/edit/propose routes read `body.principal` and
 * passed it straight to the core, so a token that names an `agent` principal
 * could send `{"principal":{"kind":"human"}}` and accept its own proposal. The
 * tests below are red on that tip: the agent's decide is a `200`, the human
 * token's principal-less decide is a `400`, and a body that disagrees with the
 * token is accepted.
 */

const AT = "2026-12-09T00:00:00.000Z";
const HUMAN = { id: "prn_human", kind: "human" as const };
const AGENT = { id: "prn_agent", kind: "agent" as const };

function token(): string {
  return randomBytes(32).toString("base64url");
}

function bearer(value: string): { authorization: string } {
  return { authorization: `Bearer ${value}` };
}

function secured(): {
  app: ReturnType<typeof buildServer>;
  store: Store;
  humanToken: string;
  agentToken: string;
} {
  const store = new Store(":memory:");
  const humanToken = token();
  const agentToken = token();
  store.putPrincipal({
    ...HUMAN,
    ownerId: "local",
    scopes: ["ideas:write"],
    createdAt: AT,
  });
  store.putPrincipal({
    ...AGENT,
    ownerId: "local",
    scopes: ["ideas:write"],
    createdAt: AT,
  });
  store.putToken({ principalId: HUMAN.id, token: humanToken, at: AT });
  store.putToken({ principalId: AGENT.id, token: agentToken, at: AT });
  return {
    app: buildServer({
      store,
      auth: { token: humanToken },
      host: "127.0.0.1",
      port: 4312,
    }),
    store,
    humanToken,
    agentToken,
  };
}

async function propose(
  app: ReturnType<typeof buildServer>,
  token: string,
  principal: unknown,
): Promise<{ id: string }> {
  const res = await app.inject({
    method: "POST",
    url: "/v1/ideas/idea_arsenic/suggestions",
    headers: bearer(token),
    payload: { kind: "hypothesis", payload: { title: "Cheaper sensor" }, principal },
  });
  assert.equal(res.statusCode, 201);
  return (res.json() as { suggestion: { id: string } }).suggestion;
}

test("#581 an agent token cannot accept its proposal by claiming a human principal", async () => {
  const { app, store, agentToken } = secured();
  try {
    const suggestion = await propose(app, agentToken, AGENT);
    assert.equal(store.getSuggestion(suggestion.id)?.proposed_by, AGENT.id);

    const res = await app.inject({
      method: "POST",
      url: `/v1/suggestions/${suggestion.id}/decide`,
      headers: bearer(agentToken),
      payload: { decision: "accepted", principal: HUMAN },
    });
    assert.equal(res.statusCode, 403);
    assert.equal(
      (res.json() as { error: { code: string } }).error.code,
      "PRINCIPAL_MISMATCH",
    );
    assert.equal(
      store.getSuggestion(suggestion.id)?.status,
      "proposed",
      "the refused decision wrote nothing",
    );
  } finally {
    await app.close();
    store.close();
  }
});

test("#581 an agent token cannot propose as a human principal", async () => {
  const { app, store, agentToken } = secured();
  try {
    const res = await app.inject({
      method: "POST",
      url: "/v1/ideas/idea_arsenic/suggestions",
      headers: bearer(agentToken),
      payload: { kind: "hypothesis", payload: { title: "x" }, principal: HUMAN },
    });
    assert.equal(res.statusCode, 403);
    assert.equal(
      (res.json() as { error: { code: string } }).error.code,
      "PRINCIPAL_MISMATCH",
    );
    assert.equal(store.listSuggestions("idea_arsenic").length, 0);
  } finally {
    await app.close();
    store.close();
  }
});

test("#581 the token principal decides without restating itself in the body", async () => {
  const { app, store, humanToken, agentToken } = secured();
  try {
    const suggestion = await propose(app, agentToken, AGENT);
    const res = await app.inject({
      method: "POST",
      url: `/v1/suggestions/${suggestion.id}/decide`,
      headers: bearer(humanToken),
      payload: { decision: "accepted" },
    });
    assert.equal(res.statusCode, 200);
    const stored = store.getSuggestion(suggestion.id);
    assert.equal(stored?.status, "accepted");
    assert.equal(stored?.decided_by, HUMAN.id);
  } finally {
    await app.close();
    store.close();
  }
});

test("#581 an agent token cannot edit as a human principal", async () => {
  const { app, store, agentToken } = secured();
  try {
    const suggestion = await propose(app, agentToken, AGENT);
    const res = await app.inject({
      method: "POST",
      url: `/v1/suggestions/${suggestion.id}/edit`,
      headers: bearer(agentToken),
      payload: { payload: { title: "edited" }, principal: HUMAN },
    });
    assert.equal(res.statusCode, 403);
    assert.equal(
      (res.json() as { error: { code: string } }).error.code,
      "PRINCIPAL_MISMATCH",
    );
  } finally {
    await app.close();
    store.close();
  }
});

test("#581 a malformed body principal is still a 400, not a mismatch", async () => {
  const { app, store, humanToken } = secured();
  try {
    const res = await app.inject({
      method: "POST",
      url: "/v1/ideas/idea_arsenic/suggestions",
      headers: bearer(humanToken),
      payload: { kind: "hypothesis", payload: { title: "x" }, principal: { kind: "robot" } },
    });
    assert.equal(res.statusCode, 400);
    assert.equal(
      (res.json() as { error: { code: string } }).error.code,
      "INVALID_PRINCIPAL",
    );
  } finally {
    await app.close();
    store.close();
  }
});
