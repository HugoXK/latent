import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";

import { createApplication } from "@latent/core";
import type { Claim } from "@latent/core";
import { TemplateReconstructor } from "@latent/adapters";
import { igem } from "@latent/vertical-igem";
import { Store } from "@latent/store";

import { buildServer } from "../src/index.js";

/**
 * #360 AC4/AC5 — the audit view is a read surface over what the store already
 * recorded: the event log verbatim (every recorded `data` field stays visible)
 * and the claims with their verifier, verified-at time and a span hash derived
 * at read time. The hash is never persisted: the claim schema has no such field
 * and the stored claim keeps no such key.
 */

const SPAN = "Results, p. 4: 0.5 µg/L";
const REASON = "reason verbatim: audit test";

const VERIFIED_CLAIM = {
  id: "clm_audit0001",
  text: "The soil biosensor reaches 0.5 µg/L in the field.",
  status: "verified",
  confidence: 0.82,
  confidence_basis: "A",
  sources: [
    {
      kind: "paper",
      url: "https://example.org/biosensor",
      title: "A field sensor for mercury",
      span: SPAN,
      snapshot_hash: null,
      accessed_at: "2026-01-02T00:00:00Z",
    },
  ],
  contradictions: [],
  verified_at: "2026-01-03T10:00:00Z",
  verifier: "deterministic-span-v1",
  schema_version: "1.0.0",
} as Claim;

const BARE_CLAIM = {
  id: "clm_audit0002",
  text: "The readout is still unclear.",
  status: "inferred",
  confidence: 0.4,
  confidence_basis: "C",
  sources: [
    {
      kind: "web",
      url: "https://example.org/thread",
      title: null,
      span: null,
      snapshot_hash: null,
      accessed_at: "2026-01-02T00:00:00Z",
    },
  ],
  contradictions: [],
  verified_at: null,
  verifier: null,
  schema_version: "1.0.0",
} as Claim;

async function captureAndDevelop(app: ReturnType<typeof buildServer>) {
  const fragmentRes = await app.inject({
    method: "POST",
    url: "/v1/fragments",
    payload: { content: "soil biosensor for heavy metals" },
  });
  assert.equal(fragmentRes.statusCode, 201);
  const fragment = fragmentRes.json() as { id: string };

  const ideaRes = await app.inject({
    method: "POST",
    url: "/v1/ideas",
    payload: { fragment_id: fragment.id, vertical: "igem" },
  });
  assert.equal(ideaRes.statusCode, 201);
  return ideaRes.json() as { idea: { id: string }; gates: Array<{ id: string }> };
}

test("audit: an unknown idea is a typed 404, not an empty view", async () => {
  const store = new Store(":memory:");
  const app = buildServer({ auth: "off", store });
  try {
    const res = await app.inject({ method: "GET", url: "/v1/ideas/idea_missing/audit" });
    assert.equal(res.statusCode, 404);
    const body = res.json() as { error: { code: string; message: string } };
    assert.equal(body.error.code, "NOT_FOUND");
  } finally {
    await app.close();
    store.close();
  }
});

test("audit: transitions are the event log verbatim, in at order", async () => {
  const store = new Store(":memory:");
  const app = buildServer({ auth: "off", store });
  try {
    const developed = await captureAndDevelop(app);
    const ideaId = developed.idea.id;

    // The CLI's bulk decision path records the reason in the event
    // (`packages/core/src/application.ts:712`); the single-gate HTTP route
    // records `{gate_id, status, decided_by}` only. Deciding through the real
    // application keeps the reason a recorded fact rather than a test fixture.
    const service = createApplication({
      store,
      reconstructor: new TemplateReconstructor(),
      vertical: igem,
    });
    service.decideGates(ideaId, "pass", { reason: REASON });

    const res = await app.inject({ method: "GET", url: `/v1/ideas/${ideaId}/audit` });
    assert.equal(res.statusCode, 200);
    const body = res.json() as {
      idea_id: string;
      transitions: Array<{ id: string; at: string; type: string; data: unknown }>;
      claims: unknown[];
    };
    assert.equal(body.idea_id, ideaId);

    const stored = store.listEvents("local", ideaId);
    assert.equal(body.transitions.length, stored.length);
    assert.deepEqual(
      body.transitions,
      stored.map((event) => ({
        id: event.id,
        at: event.at,
        type: event.type,
        data: event.data,
      })),
    );

    const ats = body.transitions.map((event) => event.at);
    assert.deepEqual(ats, [...ats].sort());

    const gateEvents = body.transitions.filter((event) => event.type === "gate.decided");
    assert.ok(gateEvents.length > 0);
    const decided = gateEvents[0] as { data: { reason?: string } };
    assert.equal(decided.data.reason, REASON);
  } finally {
    await app.close();
    store.close();
  }
});

test("audit: the span hash is derived at read time and never stored", async () => {
  const store = new Store(":memory:");
  const app = buildServer({ auth: "off", store });
  try {
    const developed = await captureAndDevelop(app);
    const ideaId = developed.idea.id;
    store.putClaims(ideaId, [VERIFIED_CLAIM, BARE_CLAIM], "local");
    assert.equal("span_hash" in (store.listClaims(ideaId, "local")[0] as object), false);

    const res = await app.inject({ method: "GET", url: `/v1/ideas/${ideaId}/audit` });
    assert.equal(res.statusCode, 200);
    const body = res.json() as {
      claims: Array<{
        id: string;
        status: string;
        verifier: string | null;
        verified_at: string | null;
        sources: Array<{ kind: string; url: string; span_sha256: string | null }>;
      }>;
    };

    const verified = body.claims.find((claim) => claim.id === VERIFIED_CLAIM.id);
    assert.ok(verified, "the verified claim is missing from the audit view");
    const expected = createHash("sha256").update(SPAN).digest("hex");
    assert.deepEqual(verified, {
      id: VERIFIED_CLAIM.id,
      status: "verified",
      verifier: "deterministic-span-v1",
      verified_at: "2026-01-03T10:00:00Z",
      sources: [
        {
          kind: "paper",
          url: "https://example.org/biosensor",
          span_sha256: expected,
        },
      ],
    });

    const bare = body.claims.find((claim) => claim.id === BARE_CLAIM.id);
    assert.ok(bare, "the inferred claim is missing from the audit view");
    assert.equal(bare.sources[0]?.span_sha256, null);

    assert.equal(JSON.stringify(body).includes('"span_hash"'), false);
  } finally {
    await app.close();
    store.close();
  }
});
