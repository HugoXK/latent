import test from "node:test";
import assert from "node:assert/strict";
import { buildServer } from "../src/index.js";
import { Store } from "@latent/store";

async function fixture() {
  const store = new Store(":memory:");
  const app = buildServer({ auth: "off", store });
  const fragmentRes = await app.inject({
    method: "POST",
    url: "/v1/fragments",
    payload: { content: "soil biosensor for arsenic" },
  });
  assert.equal(fragmentRes.statusCode, 201);
  const fragment = fragmentRes.json() as { id: string };
  const ideaRes = await app.inject({
    method: "POST",
    url: "/v1/ideas",
    payload: { fragment_id: fragment.id, vertical: "igem" },
  });
  assert.equal(ideaRes.statusCode, 201);
  const idea = ideaRes.json() as {
    idea: { id: string };
    claims: Array<{ id: string; text: string; status: string }>;
  };
  // The template claim is grade C, which the schema forbids verifying. Move it
  // to grade B so the test exercises the promotion path, not the C refusal.
  const stored = store.listClaims(idea.idea.id, "local");
  const first = stored[0]!;
  const claim = { ...first, confidence_basis: "B" as const };
  store.putClaims(idea.idea.id, [claim], "local");
  return { store, app, idea, claim };
}

test("a supporting span over HTTP promotes the claim and writes two events", async () => {
  const { store, app, idea, claim } = await fixture();
  try {
    const before = store.listEvents("local", idea.idea.id).map((event) => event.type);
    assert.equal(before.includes("claim.source_added"), false);

    const res = await app.inject({
      method: "POST",
      url: `/v1/ideas/${idea.idea.id}/claims/${claim.id}/sources`,
      payload: {
        kind: "web",
        url: "https://example.org/readout",
        span: claim.text,
      },
    });
    assert.equal(res.statusCode, 200, res.body);
    const body = res.json() as {
      claim: { status: string; sources: unknown[]; verifier: string | null };
      promotion: { outcome: string; status: string };
      snapshot_basis: string;
    };
    assert.equal(body.promotion.outcome, "verified");
    assert.equal(body.claim.status, "verified");
    assert.equal(body.claim.sources.length, 1);
    assert.equal(body.claim.verifier, "deterministic-span-v1");
    assert.equal(body.snapshot_basis, "span");

    const types = store.listEvents("local", idea.idea.id).map((event) => event.type);
    assert.equal(types.filter((type) => type === "claim.source_added").length, 1);
    assert.equal(types.filter((type) => type === "claim.verified").length, 1);

    const reread = await app.inject({
      method: "GET",
      url: `/v1/ideas/${idea.idea.id}`,
    });
    assert.equal(reread.statusCode, 200);
    const view = reread.json() as { claims: Array<{ id: string; status: string }> };
    assert.equal(
      view.claims.find((item) => item.id === claim.id)?.status,
      "verified",
    );
  } finally {
    await app.close();
  }
});

test("a contradictory span is refused as evidence, not promoted", async () => {
  const { app, idea, claim } = await fixture();
  try {
    const res = await app.inject({
      method: "POST",
      url: `/v1/ideas/${idea.idea.id}/claims/${claim.id}/sources`,
      payload: {
        kind: "paper",
        url: "https://example.org/refutation",
        span: "the readout, host and sample matrix are confirmed",
      },
    });
    assert.equal(res.statusCode, 200, res.body);
    const body = res.json() as {
      claim: { status: string; contradictions?: unknown[] };
      promotion: { outcome: string };
    };
    assert.equal(body.promotion.outcome, "contradicted");
    assert.equal(body.claim.status, "contradicted");
    assert.equal(body.claim.contradictions?.length, 1);
  } finally {
    await app.close();
  }
});

test("a veto span that lands after a support span records the contradiction over HTTP", async () => {
  // The same mixed-span case as the core test, through the route: support first
  // -> verified, then a span that vetoes -> the verifier reports
  // `CONTRADICTED_BY_SPAN: ...` and the route must answer 200 with
  // `contradicted` and the vetoing source in `contradictions`, not a silent
  // `unsupported`.
  const { app, idea, claim } = await fixture();
  try {
    const supported = await app.inject({
      method: "POST",
      url: `/v1/ideas/${idea.idea.id}/claims/${claim.id}/sources`,
      payload: { kind: "web", url: "https://example.org/support", span: claim.text },
    });
    assert.equal(supported.statusCode, 200, supported.body);
    assert.equal(
      (supported.json() as { claim: { status: string } }).claim.status,
      "verified",
    );

    const vetoed = await app.inject({
      method: "POST",
      url: `/v1/ideas/${idea.idea.id}/claims/${claim.id}/sources`,
      payload: {
        kind: "paper",
        url: "https://example.org/veto",
        span: "the readout, host and sample matrix are confirmed",
      },
    });
    assert.equal(vetoed.statusCode, 200, vetoed.body);
    const body = vetoed.json() as {
      claim: { status: string; contradictions?: Array<{ url: string }> };
      promotion: { status: string; outcome: string };
    };
    assert.equal(body.promotion.outcome, "contradicted");
    assert.equal(body.claim.status, "contradicted");
    assert.equal(body.claim.contradictions?.length, 1);
    assert.equal(body.claim.contradictions?.[0]?.url, "https://example.org/veto");
  } finally {
    await app.close();
  }
});

test("re-judging a held span that vetoes is a 200 with that source listed", async () => {
  const { store, app, idea, claim } = await fixture();
  try {
    const attached = await app.inject({
      method: "POST",
      url: `/v1/ideas/${idea.idea.id}/claims/${claim.id}/sources`,
      payload: { kind: "web", url: "https://example.org/readout", span: claim.text },
    });
    assert.equal(attached.statusCode, 200, attached.body);

    const held = store.listClaims(idea.idea.id, "local").find((item) => item.id === claim.id)!;
    const source = held.sources[0]!;
    // Simulate #26: the held page changed, so the span now vetoes the claim.
    store.putClaims(idea.idea.id, [
      {
        ...held,
        sources: [
          { ...source, span: "the readout, host and sample matrix are confirmed" },
        ],
      },
    ], "local");

    const res = await app.inject({
      method: "POST",
      url: `/v1/ideas/${idea.idea.id}/claims/${claim.id}/verify`,
    });
    assert.equal(res.statusCode, 200, res.body);
    const body = res.json() as {
      claim: { status: string; contradictions?: Array<{ url: string }> };
      promotion: { status: string; outcome: string };
    };
    assert.equal(body.promotion.outcome, "contradicted");
    assert.equal(body.claim.status, "contradicted");
    assert.equal(body.claim.contradictions?.length, 1);
    assert.equal(body.claim.contradictions?.[0]?.url, source.url);
  } finally {
    await app.close();
  }
});

test("an invalid kind is a 400 with a stable code, not a 500", async () => {
  const { app, idea, claim } = await fixture();
  try {
    const res = await app.inject({
      method: "POST",
      url: `/v1/ideas/${idea.idea.id}/claims/${claim.id}/sources`,
      payload: { kind: "blog", url: "https://example.org/x", span: claim.text },
    });
    assert.equal(res.statusCode, 400);
    assert.equal(
      (res.json() as { error: { code: string } }).error.code,
      "INVALID_SOURCE_KIND",
    );
  } finally {
    await app.close();
  }
});

test("an unknown claim is a 404", async () => {
  const { app, idea } = await fixture();
  try {
    const res = await app.inject({
      method: "POST",
      url: `/v1/ideas/${idea.idea.id}/claims/clm_missing01/sources`,
      payload: { kind: "web", url: "https://example.org/x" },
    });
    assert.equal(res.statusCode, 404);
    assert.equal(
      (res.json() as { error: { code: string } }).error.code,
      "NOT_FOUND",
    );
  } finally {
    await app.close();
  }
});

test("verify re-judges the sources a claim already holds", async () => {
  const { store, app, idea, claim } = await fixture();
  try {
    const attached = await app.inject({
      method: "POST",
      url: `/v1/ideas/${idea.idea.id}/claims/${claim.id}/sources`,
      payload: { kind: "web", url: "https://example.org/readout", span: claim.text },
    });
    assert.equal(attached.statusCode, 200);

    const res = await app.inject({
      method: "POST",
      url: `/v1/ideas/${idea.idea.id}/claims/${claim.id}/verify`,
    });
    assert.equal(res.statusCode, 200, res.body);
    const body = res.json() as {
      claim: { status: string };
      promotion: { status: string };
    };
    assert.equal(body.promotion.status, "verified");
    assert.equal(body.claim.status, "verified");
    // A re-verification that changes nothing writes no state-change event.
    const verified = store
      .listEvents("local", idea.idea.id)
      .filter((event) => event.type === "claim.verified");
    assert.equal(verified.length, 1);
  } finally {
    await app.close();
  }
});
