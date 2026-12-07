import test from "node:test";
import assert from "node:assert/strict";
import {
  DeterministicClaimVerifier,
  SOURCE_KINDS,
  ClaimSourceError,
  assertValid,
  attachClaimSource,
  sourceEventPayload,
  verifyClaimSources,
} from "../src/index.js";
import type { Claim } from "../src/index.js";

const NOW = "2026-11-25T00:00:00Z";

function claim(overrides: Partial<Claim> = {}): Claim {
  return {
    id: "clm_sources0001",
    text: "The limit of detection is 10 ng/mL.",
    status: "inferred",
    confidence: 0.5,
    confidence_basis: "B",
    sources: [],
    ...overrides,
  };
}

function verifier(): DeterministicClaimVerifier {
  return new DeterministicClaimVerifier({ now: () => NOW });
}

test("the schema's seven source kinds are the set this code accepts", () => {
  assert.deepEqual([...SOURCE_KINDS].sort(), [
    "dataset",
    "experiment",
    "expert",
    "paper",
    "registry",
    "web",
    "wiki",
  ]);
});

test("a supporting span promotes an inferred claim to verified", async () => {
  const result = await attachClaimSource(
    claim(),
    {
      kind: "paper",
      url: "https://example.org/paper",
      span: "the limit of detection was 10 ng/mL",
      accessed_at: NOW,
    },
    { verifier: verifier() },
  );

  assert.equal(result.claim.status, "verified");
  assert.equal(result.claim.verified_at, NOW);
  assert.equal(result.claim.verifier, "deterministic-span-v1");
  assert.equal(result.claim.sources.length, 1);
  assert.equal(result.promotion.outcome, "verified");
  assert.equal(result.snapshot_basis, "span");
  // The excerpt is bound by a hash, so a later re-fetch can detect a change.
  assert.match(result.source.snapshot_hash ?? "", /^[0-9a-f]{64}$/);
});

test("an explicit content hash wins over the span-derived hash", async () => {
  const result = await attachClaimSource(
    claim(),
    {
      kind: "paper",
      url: "https://example.org/paper",
      span: "the limit of detection was 10 ng/mL",
      content: "full page text",
      accessed_at: NOW,
    },
    { verifier: verifier() },
  );
  assert.equal(result.snapshot_basis, "content");
  assert.equal(result.claim.status, "verified");
  assert.notEqual(
    result.source.snapshot_hash,
    sourceEventPayload(result.source, result.verification).span_hash,
  );
});

test("a span that states the opposite is a contradiction, not support", async () => {
  const result = await attachClaimSource(
    claim(),
    {
      kind: "paper",
      url: "https://example.org/paper",
      span: "the limit of detection is not 10 ng/mL",
      accessed_at: NOW,
    },
    { verifier: verifier() },
  );

  assert.equal(result.promotion.outcome, "contradicted");
  assert.equal(result.claim.status, "contradicted");
  assert.equal(result.claim.contradictions?.length, 1);
  assert.equal(result.claim.contradictions?.[0]?.url, "https://example.org/paper");
});

test("a span that shares too few terms does not promote and does not contradict", async () => {
  const result = await attachClaimSource(
    claim(),
    {
      kind: "web",
      url: "https://example.org/about",
      span: "unrelated text about a different experiment",
      accessed_at: NOW,
    },
    { verifier: verifier() },
  );

  assert.equal(result.promotion.outcome, "unchanged");
  assert.equal(result.claim.status, "inferred");
  assert.equal(result.claim.sources.length, 1);
});

test("re-verifying a claim whose span disappeared demotes it to unsupported", async () => {
  const promoted = await attachClaimSource(
    claim(),
    {
      kind: "paper",
      url: "https://example.org/paper",
      span: "the limit of detection was 10 ng/mL",
      accessed_at: NOW,
    },
    { verifier: verifier() },
  );
  assert.equal(promoted.claim.status, "verified");

  const stripped: Claim = {
    ...promoted.claim,
    sources: promoted.claim.sources.map((source) => ({ ...source, span: null })),
  };
  const result = await verifyClaimSources(stripped, { verifier: verifier() });
  assert.equal(result.promotion.outcome, "unsupported");
  assert.equal(result.claim.status, "unsupported");
});

test("re-judging a held span that vetoes lists the source that supplied it", async () => {
  const promoted = await attachClaimSource(
    claim(),
    {
      kind: "paper",
      url: "https://example.org/paper",
      span: "the limit of detection was 10 ng/mL",
      accessed_at: NOW,
    },
    { verifier: verifier() },
  );
  assert.equal(promoted.claim.status, "verified");
  const held = promoted.claim.sources[0]!;

  const changed: Claim = {
    ...promoted.claim,
    sources: [
      { ...held, span: "the limit of detection is not 10 ng/mL" },
    ],
  };
  const result = await verifyClaimSources(changed, { verifier: verifier() });

  assert.equal(result.promotion.outcome, "contradicted");
  assert.equal(result.claim.status, "contradicted");
  assert.equal(result.claim.contradictions?.length, 1);
  assert.equal(result.claim.contradictions?.[0]?.url, held.url);
  // The contradiction row must be a row the claim schema accepts; `source:
  // null` used to write `contradicted` with an empty list and fail at the store.
  assert.doesNotThrow(() => assertValid("claim", result.claim));
});

test("a supporting span does not hide a vetoing span", async () => {
  const supporting = {
    kind: "paper",
    url: "https://example.org/support",
    span: "the limit of detection was 10 ng/mL",
    accessed_at: NOW,
  };
  const first = await attachClaimSource(claim(), supporting, {
    verifier: verifier(),
  });
  assert.equal(first.claim.status, "verified");

  const vetoing = {
    kind: "paper",
    url: "https://example.org/veto",
    span: "the limit of detection is not 10 ng/mL",
    accessed_at: NOW,
  };
  const result = await attachClaimSource(first.claim, vetoing, {
    verifier: verifier(),
  });

  // The verifier prefixes the veto when another span supports; the promotion
  // rule must still read that as a contradiction (the point of this test).
  assert.equal(
    result.verification.reason.startsWith("CONTRADICTED_BY_SPAN:"),
    true,
  );
  assert.equal(result.promotion.outcome, "contradicted");
  assert.equal(result.claim.status, "contradicted");
  assert.ok((result.claim.contradictions?.length ?? 0) >= 1);
  assert.equal(
    result.claim.contradictions?.some((item) => item.url === vetoing.url),
    true,
  );
  // The supporting span stays a source; only the vetoing span is the
  // contradiction the schema needs.
  assert.equal(result.claim.sources.length, 2);
  assert.equal(
    result.claim.sources.some((item) => item.url === supporting.url),
    true,
  );
  assert.doesNotThrow(() => assertValid("claim", result.claim));
});

test("an invalid kind is refused by name", async () => {
  await assert.rejects(
    attachClaimSource(claim(), {
      kind: "blog",
      url: "https://example.org/paper",
      span: "the limit of detection was 10 ng/mL",
    }),
    (error: unknown) =>
      error instanceof ClaimSourceError && error.code === "INVALID_SOURCE_KIND",
  );
});

test("a malformed snapshot hash is refused", async () => {
  await assert.rejects(
    attachClaimSource(claim(), {
      kind: "paper",
      url: "https://example.org/paper",
      span: "the limit of detection was 10 ng/mL",
      snapshot_hash: "not-a-hash",
    }),
    (error: unknown) =>
      error instanceof ClaimSourceError &&
      error.code === "INVALID_SNAPSHOT_HASH",
  );
});

test("the event payload carries hashes, never the raw span or URL", async () => {
  const result = await attachClaimSource(
    claim(),
    {
      kind: "paper",
      url: "https://example.org/private?token=secret",
      span: "the limit of detection was 10 ng/mL",
      accessed_at: NOW,
    },
    { verifier: verifier() },
  );
  const payload = sourceEventPayload(result.source, result.verification);
  const json = JSON.stringify(payload);
  assert.equal(json.includes("secret"), false);
  assert.equal(json.includes("limit of detection"), false);
  assert.match(String(payload.source_url_hash), /^[0-9a-f]{64}$/);
});
