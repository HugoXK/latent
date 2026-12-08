import test from "node:test";
import assert from "node:assert/strict";
import { Store } from "@latent/store";
import { createApplication } from "../src/application.js";
import {
  ClaimSourceError,
  attachClaimSource,
  verifyClaimSources,
} from "../src/index.js";
import type { Claim, ClaimVerification, ClaimVerifier, Idea } from "../src/index.js";
import type { Reconstructor } from "../src/ports.js";
import type { VerticalPack } from "../src/vertical.js";

/**
 * #546: `attachClaimSource` read the claim, awaited the verifier, then wrote a
 * claim computed from that pre-await snapshot. Two attaches started together
 * both judged one source, and the second write dropped the first — including a
 * veto. These tests pin the serialize-per-claim fix and the refusal to guess a
 * contradiction's source.
 */

const NOW = "2026-12-08T00:00:00.000Z";
const IDEA = "idea_atomic0001";
const CLAIM = "clm_atomic0001";

const vertical: VerticalPack = {
  id: "test",
  name: "Test",
  variables: [],
  questions: [],
  gates: [],
  briefTemplate: "brief",
};

const reconstructor: Reconstructor = {
  async reconstruct() {
    throw new Error("not used");
  },
};

function claim(overrides: Partial<Claim> = {}): Claim {
  return {
    id: CLAIM,
    text: "The limit of detection is 10 ng/mL.",
    status: "inferred",
    confidence: 0.5,
    confidence_basis: "B",
    sources: [],
    ...overrides,
  };
}

function source(url: string, span: string, hash: string) {
  return {
    kind: "paper" as const,
    url,
    title: null,
    span,
    snapshot_hash: hash.repeat(64),
    accessed_at: NOW,
  };
}

const SUPPORTING = {
  kind: "paper",
  url: "https://example.org/support",
  span: "the limit of detection was 10 ng/mL",
  snapshot_hash: "a".repeat(64),
  accessed_at: NOW,
};

const VETOING = {
  kind: "paper",
  url: "https://example.org/veto",
  span: "the limit of detection is not 10 ng/mL",
  snapshot_hash: "b".repeat(64),
  accessed_at: NOW,
};

/** A veto without a span_hash: unambiguous with one span, a guess with two. */
function vetoWithoutSpan(): ClaimVerifier {
  return {
    async verify(probe): Promise<ClaimVerification> {
      return {
        claim_id: probe.id,
        supported: false,
        reason: "CONTRADICTED_BY_SPAN: the second span disagrees",
        verifier: "test-veto-without-span",
        checked_at: NOW,
        span_hash: null,
      };
    },
  };
}

function twoSpannedSources(): Claim {
  return claim({
    sources: [
      source("https://example.org/source-a", "the limit of detection was 10 ng/mL", "a"),
      source("https://example.org/source-b", "the limit of detection is not 10 ng/mL", "b"),
    ],
  });
}

test("two concurrent attaches keep both sources and the later veto", async () => {
  const store = new Store(":memory:");
  store.putIdea(
    {
      id: IDEA,
      version: 1,
      title: "an idea",
      one_liner: "one line",
      status: "developed",
      hypotheses: [
        {
          id: "hyp_atomic1",
          variant: "conservative",
          statement: "do the thing",
          confidence: 0.4,
          confidence_basis: "C",
        },
      ],
      assumptions: [],
      claims: [],
      schema_version: "1.0.0",
    } satisfies Idea,
    "local",
  );
  store.putClaims(IDEA, [claim()], "local");
  const app = createApplication({ store, reconstructor, vertical, clock: () => NOW });

  // Start both before either can finish: without a per-claim queue both read
  // the empty ledger, then write one-source snapshots in completion order.
  const results = await Promise.all([
    app.attachClaimSource(IDEA, CLAIM, SUPPORTING),
    app.attachClaimSource(IDEA, CLAIM, VETOING),
  ]);
  assert.equal(results[0]!.claim.status, "verified");
  assert.equal(results[1]!.claim.status, "contradicted");

  const [stored] = store.listClaims(IDEA, "local");
  assert.ok(stored);
  assert.equal(stored.status, "contradicted");
  assert.equal(stored.sources.length, 2);
  assert.deepEqual(
    stored.sources.map((item) => item.url).sort(),
    [SUPPORTING.url, VETOING.url],
  );
  assert.equal(stored.contradictions?.[0]?.url, VETOING.url);

  const events = store.listEvents("local", IDEA).map((event) => event.type);
  assert.equal(events.filter((type) => type === "claim.source_added").length, 2);
  assert.equal(events.filter((type) => type === "claim.verified").length, 1);
  assert.equal(events.filter((type) => type === "claim.contradicted").length, 1);
});

test("a veto without span_hash over two spanned sources is refused, not guessed", async () => {
  const verifier = vetoWithoutSpan();
  await assert.rejects(
    attachClaimSource(twoSpannedSources(), SUPPORTING, { verifier }),
    (error: unknown) =>
      error instanceof ClaimSourceError && error.code === "VETO_SOURCE_UNKNOWN",
  );
  await assert.rejects(
    verifyClaimSources(twoSpannedSources(), { verifier }),
    (error: unknown) =>
      error instanceof ClaimSourceError && error.code === "VETO_SOURCE_UNKNOWN",
  );
});

test("a single spanned source still names the veto when span_hash is absent", async () => {
  const oneSpan = claim({ sources: [source("https://example.org/source-a", "the limit of detection was 10 ng/mL", "a")] });
  const result = await verifyClaimSources(oneSpan, { verifier: vetoWithoutSpan() });
  assert.equal(result.claim.status, "contradicted");
  assert.equal(result.claim.contradictions?.[0]?.url, oneSpan.sources[0]!.url);
});
