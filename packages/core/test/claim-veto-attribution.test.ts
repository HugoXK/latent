import test from "node:test";
import assert from "node:assert/strict";
import { attachClaimSource, verifyClaimSources } from "../src/index.js";
import type { Claim, ClaimVerifier } from "../src/index.js";

/**
 * `#546` finding 2 — a veto must name its source, and the code must refuse when
 * the verifier did not.
 *
 * `vetoingSource` falls back to "the only spanned source", which is sound. The
 * call site then wrote `vetoingSource(...) ?? source`: with two or more spanned
 * sources and `span_hash === null` that guessed the source just attached, which
 * may be the supporting one, and wrote it into `claim.contradictions`. The port
 * now says what it needs, and an unattributable veto is refused before any write.
 */

const NOW = "2026-12-08T00:00:00Z";

function source(url: string, span: string) {
  return {
    kind: "web" as const,
    url,
    title: null,
    span,
    snapshot_hash: null,
    accessed_at: NOW,
  };
}

function claim(): Claim {
  return {
    id: "clm_veto0001",
    text: "The limit of detection is 10 ng/mL.",
    status: "verified",
    confidence: 0.8,
    confidence_basis: "B",
    sources: [
      source("https://example.org/one", "the limit of detection is 10 ng/mL"),
      source("https://example.org/two", "we measured 10 ng/mL"),
    ],
    verifier: "deterministic-span-v1",
    verified_at: NOW,
  };
}

/** A veto with no span to attribute it to, over a claim holding two spans. */
function anonymousVeto(): ClaimVerifier {
  return {
    async verify(subject) {
      return {
        claim_id: subject.id,
        supported: false,
        reason: "CONTRADICTED_BY_SPAN: a later run disagrees",
        verifier: "test-veto-v1",
        checked_at: NOW,
        span_hash: null,
      };
    },
  };
}

test("#546 an unattributable veto is refused, not guessed", async () => {
  await assert.rejects(
    attachClaimSource(
      claim(),
      { kind: "paper", url: "https://example.org/three", span: "a third span" },
      { verifier: anonymousVeto() },
    ),
    (error: unknown) => {
      assert.ok(error instanceof Error);
      assert.match(String((error as { code?: string }).code), /VETO_SOURCE_UNKNOWN/);
      return true;
    },
  );
});

test("#546 verifyClaimSources refuses the same unattributable veto", async () => {
  await assert.rejects(
    verifyClaimSources(claim(), { verifier: anonymousVeto() }),
    (error: unknown) => {
      assert.equal((error as { code?: string }).code, "VETO_SOURCE_UNKNOWN");
      return true;
    },
  );
});

test("#546 a veto that names its span still names the right source", async () => {
  const held = claim();
  const vetoSpan = held.sources[1]!.span as string;
  const hash = (await import("node:crypto"))
    .createHash("sha256")
    .update(vetoSpan)
    .digest("hex");
  const result = await verifyClaimSources(held, {
    verifier: {
      async verify(subject) {
        return {
          claim_id: subject.id,
          supported: false,
          reason: "CONTRADICTED_BY_SPAN: a later run disagrees",
          verifier: "test-veto-v1",
          checked_at: NOW,
          span_hash: hash,
        };
      },
    },
  });
  assert.equal(result.claim.status, "contradicted");
  assert.deepEqual(
    result.claim.contradictions?.map((item) => item.url),
    ["https://example.org/two"],
  );
});

/**
 * `#546` review follow-up — the refusal above must be narrow. A claim whose
 * sources carry no span at all has nothing to disambiguate: the fallback to the
 * attached source is the pre-#546 behaviour, and a claim must never become
 * impossible to contradict (`docs/decisions/0036-contradicted-claim-blocks-brief.md`).
 */
function spanlessClaim(): Claim {
  return {
    ...claim(),
    sources: [
      {
        kind: "web" as const,
        url: "https://example.org/one",
        title: null,
        span: null,
        snapshot_hash: null,
        accessed_at: NOW,
      },
    ],
  };
}

test("#546 a claim with no spanned source is still contradicted, not refused", async () => {
  const result = await verifyClaimSources(spanlessClaim(), {
    verifier: anonymousVeto(),
  });
  assert.equal(result.claim.status, "contradicted");
  assert.deepEqual(result.claim.contradictions ?? [], []);
});

test("#546 an attach with no span to attribute records the row it was given", async () => {
  const result = await attachClaimSource(
    { ...claim(), sources: [] },
    { kind: "web", url: "https://example.org/three" },
    { verifier: anonymousVeto() },
  );
  assert.equal(result.claim.status, "contradicted");
  assert.deepEqual(
    result.claim.contradictions?.map((item) => item.url),
    ["https://example.org/three"],
  );
});
