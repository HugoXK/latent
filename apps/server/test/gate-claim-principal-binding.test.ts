import test from "node:test";
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { buildServer } from "../src/index.js";
import { Store } from "@latent/store";

/**
 * `#630` — the second half of `#614`: the three remaining write routes
 * (`gates/:gateId/decide`, `claims/:claimId/sources`, `claims/:claimId/verify`)
 * read no request principal at all, so a bearer token that disagrees with the
 * body is accepted as the deployment identity. `#614` bound the suggestion and
 * park/kill/revive routes to the token (`#581`, `#640`); these three are the
 * same class of write and take the same rule.
 *
 * The tests below are red on the unbroken tip: a disagreeing or malformed body
 * principal is ignored and the write succeeds (or the gate event names `local`
 * instead of the token principal).
 */

const AT = "2026-12-17T00:00:00.000Z";
const HUMAN = { id: "prn_human", kind: "human" as const };
const AGENT = { id: "prn_agent", kind: "agent" as const };
const SCOPES = ["fragments:write", "ideas:write", "gates:write", "claims:write"] as const;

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
  store.putPrincipal({ ...HUMAN, ownerId: "local", scopes: SCOPES, createdAt: AT });
  store.putPrincipal({ ...AGENT, ownerId: "local", scopes: SCOPES, createdAt: AT });
  store.putToken({ principalId: HUMAN.id, token: humanToken, at: AT });
  store.putToken({ principalId: AGENT.id, token: agentToken, at: AT });
  return {
    app: buildServer({
      store,
      auth: { token: humanToken },
      host: "127.0.0.1",
      port: 4398,
    }),
    store,
    humanToken,
    agentToken,
  };
}

interface Developed {
  idea: string;
  gate: string;
  claim: string;
  text: string;
}

/** Develop an idea through the public HTTP surface, as an authenticated caller. */
async function developed(
  app: ReturnType<typeof buildServer>,
  token: string,
): Promise<Developed> {
  const fragment = await app.inject({
    method: "POST",
    url: "/v1/fragments",
    headers: bearer(token),
    payload: { content: "soil biosensor for arsenic" },
  });
  assert.equal(fragment.statusCode, 201, fragment.body);
  const ideaRes = await app.inject({
    method: "POST",
    url: "/v1/ideas",
    headers: bearer(token),
    payload: { fragment_id: (fragment.json() as { id: string }).id, vertical: "igem" },
  });
  assert.equal(ideaRes.statusCode, 201, ideaRes.body);
  const body = ideaRes.json() as {
    idea: { id: string };
    gates: Array<{ id: string }>;
    claims: Array<{ id: string; text: string }>;
  };
  const gate = body.gates[0];
  const claim = body.claims[0];
  assert.ok(gate !== undefined, "a developed idea carries hard gates");
  assert.ok(claim !== undefined, "a developed idea carries claims");
  return { idea: body.idea.id, gate: gate.id, claim: claim.id, text: claim.text };
}

/** The template claim is grade C; move it to B so a source attach is a real path. */
function makeGradeB(store: Store, ideaId: string, claimId: string): void {
  const claim = store.listClaims(ideaId, "local").find((item) => item.id === claimId)!;
  store.putClaims(ideaId, [{ ...claim, confidence_basis: "B" as const }], "local");
}

function gateDecision(store: Store, ideaId: string) {
  return store
    .listEvents("local", ideaId)
    .find((event) => event.type === "gate.decided");
}

test("#630 a gate decision whose body principal disagrees with the token is 403 PRINCIPAL_MISMATCH", async () => {
  const { app, store, humanToken } = secured();
  try {
    const { idea, gate } = await developed(app, humanToken);
    const before = store.listGates(idea, "local").find((item) => item.id === gate)?.status;
    const res = await app.inject({
      method: "POST",
      url: `/v1/ideas/${idea}/gates/${gate}/decide`,
      headers: bearer(humanToken),
      payload: { status: "fail", principal: AGENT },
    });
    assert.equal(res.statusCode, 403, res.body);
    assert.equal((res.json() as { error: { code: string } }).error.code, "PRINCIPAL_MISMATCH");
    assert.equal(store.listGates(idea, "local").find((item) => item.id === gate)?.status, before);
    assert.equal(gateDecision(store, idea), undefined, "the refused decision wrote no event");
  } finally {
    await app.close();
    store.close();
  }
});

test("#630 a gate decision with a malformed body principal is 400 INVALID_PRINCIPAL", async () => {
  const { app, store, humanToken } = secured();
  try {
    const { idea, gate } = await developed(app, humanToken);
    const res = await app.inject({
      method: "POST",
      url: `/v1/ideas/${idea}/gates/${gate}/decide`,
      headers: bearer(humanToken),
      payload: { status: "fail", principal: { kind: "robot" } },
    });
    assert.equal(res.statusCode, 400, res.body);
    assert.equal((res.json() as { error: { code: string } }).error.code, "INVALID_PRINCIPAL");
    assert.equal(gateDecision(store, idea), undefined);
  } finally {
    await app.close();
    store.close();
  }
});

test("#630 a token gate decision without a body principal writes the token principal", async () => {
  const { app, store, humanToken } = secured();
  try {
    const { idea, gate } = await developed(app, humanToken);
    const res = await app.inject({
      method: "POST",
      url: `/v1/ideas/${idea}/gates/${gate}/decide`,
      headers: bearer(humanToken),
      payload: { status: "fail" },
    });
    assert.equal(res.statusCode, 200, res.body);
    const event = gateDecision(store, idea);
    assert.ok(event !== undefined, "the decision appended a gate.decided event");
    assert.equal((event.data as { principal_id?: string }).principal_id, HUMAN.id);
    assert.equal((event.data as { principal_kind?: string }).principal_kind, "human");
  } finally {
    await app.close();
    store.close();
  }
});

test("#630 a source attach whose body principal disagrees with the token is 403 PRINCIPAL_MISMATCH", async () => {
  const { app, store, humanToken } = secured();
  try {
    const { idea, claim, text } = await developed(app, humanToken);
    makeGradeB(store, idea, claim);
    const res = await app.inject({
      method: "POST",
      url: `/v1/ideas/${idea}/claims/${claim}/sources`,
      headers: bearer(humanToken),
      payload: {
        kind: "web",
        url: "https://example.org/readout",
        span: text,
        principal: AGENT,
      },
    });
    assert.equal(res.statusCode, 403, res.body);
    assert.equal((res.json() as { error: { code: string } }).error.code, "PRINCIPAL_MISMATCH");
    assert.equal(store.listClaims(idea, "local").find((item) => item.id === claim)?.sources.length, 0);
    assert.equal(
      store.listEvents("local", idea).some((event) => event.type === "claim.source_added"),
      false,
      "the refused attach wrote no source event",
    );
  } finally {
    await app.close();
    store.close();
  }
});

test("#630 a source attach with a malformed body principal is 400 INVALID_PRINCIPAL", async () => {
  const { app, store, humanToken } = secured();
  try {
    const { idea, claim, text } = await developed(app, humanToken);
    makeGradeB(store, idea, claim);
    const res = await app.inject({
      method: "POST",
      url: `/v1/ideas/${idea}/claims/${claim}/sources`,
      headers: bearer(humanToken),
      payload: {
        kind: "web",
        url: "https://example.org/readout",
        span: text,
        principal: { kind: "robot" },
      },
    });
    assert.equal(res.statusCode, 400, res.body);
    assert.equal((res.json() as { error: { code: string } }).error.code, "INVALID_PRINCIPAL");
    assert.equal(store.listClaims(idea, "local").find((item) => item.id === claim)?.sources.length, 0);
  } finally {
    await app.close();
    store.close();
  }
});

test("#630 a re-judge whose body principal disagrees with the token is 403 PRINCIPAL_MISMATCH", async () => {
  const { app, store, humanToken } = secured();
  try {
    const { idea, claim } = await developed(app, humanToken);
    const res = await app.inject({
      method: "POST",
      url: `/v1/ideas/${idea}/claims/${claim}/verify`,
      headers: bearer(humanToken),
      payload: { principal: AGENT },
    });
    assert.equal(res.statusCode, 403, res.body);
    assert.equal((res.json() as { error: { code: string } }).error.code, "PRINCIPAL_MISMATCH");
  } finally {
    await app.close();
    store.close();
  }
});

test("#630 a re-judge with a malformed body principal is 400 INVALID_PRINCIPAL", async () => {
  const { app, store, humanToken } = secured();
  try {
    const { idea, claim } = await developed(app, humanToken);
    const res = await app.inject({
      method: "POST",
      url: `/v1/ideas/${idea}/claims/${claim}/verify`,
      headers: bearer(humanToken),
      payload: { principal: { kind: "robot" } },
    });
    assert.equal(res.statusCode, 400, res.body);
    assert.equal((res.json() as { error: { code: string } }).error.code, "INVALID_PRINCIPAL");
  } finally {
    await app.close();
    store.close();
  }
});

test("#630 the token principal still attaches a source and re-judges without restating itself", async () => {
  const { app, store, humanToken } = secured();
  try {
    const { idea, claim, text } = await developed(app, humanToken);
    makeGradeB(store, idea, claim);
    const attached = await app.inject({
      method: "POST",
      url: `/v1/ideas/${idea}/claims/${claim}/sources`,
      headers: bearer(humanToken),
      payload: { kind: "web", url: "https://example.org/readout", span: text },
    });
    assert.equal(attached.statusCode, 200, attached.body);
    assert.equal(store.listClaims(idea, "local").find((item) => item.id === claim)?.sources.length, 1);
    const verified = await app.inject({
      method: "POST",
      url: `/v1/ideas/${idea}/claims/${claim}/verify`,
      headers: bearer(humanToken),
      payload: {},
    });
    assert.equal(verified.statusCode, 200, verified.body);
  } finally {
    await app.close();
    store.close();
  }
});

test("#630 auth off keeps the three routes working with no bearer and no body principal", async () => {
  const store = new Store(":memory:");
  const app = buildServer({ auth: "off", store, host: "127.0.0.1", port: 4399 });
  try {
    const fragment = await app.inject({
      method: "POST",
      url: "/v1/fragments",
      payload: { content: "soil biosensor for arsenic" },
    });
    assert.equal(fragment.statusCode, 201, fragment.body);
    const ideaRes = await app.inject({
      method: "POST",
      url: "/v1/ideas",
      payload: { fragment_id: (fragment.json() as { id: string }).id, vertical: "igem" },
    });
    assert.equal(ideaRes.statusCode, 201, ideaRes.body);
    const body = ideaRes.json() as {
      idea: { id: string };
      gates: Array<{ id: string }>;
      claims: Array<{ id: string; text: string }>;
    };
    const idea = body.idea.id;
    const gate = body.gates[0]!.id;
    const claim = body.claims[0]!;
    makeGradeB(store, idea, claim.id);

    const decided = await app.inject({
      method: "POST",
      url: `/v1/ideas/${idea}/gates/${gate}/decide`,
      payload: { status: "fail" },
    });
    assert.equal(decided.statusCode, 200, decided.body);

    const attached = await app.inject({
      method: "POST",
      url: `/v1/ideas/${idea}/claims/${claim.id}/sources`,
      payload: { kind: "web", url: "https://example.org/readout", span: claim.text },
    });
    assert.equal(attached.statusCode, 200, attached.body);

    const verified = await app.inject({
      method: "POST",
      url: `/v1/ideas/${idea}/claims/${claim.id}/verify`,
      payload: {},
    });
    assert.equal(verified.statusCode, 200, verified.body);
  } finally {
    await app.close();
    store.close();
  }
});
