import test from "node:test";
import assert from "node:assert/strict";
import { SnapshotRequiredError, requireSnapshots, snapshotClaim } from "../src/index.js";
import type { Claim } from "../src/index.js";

// #174 AC4: a verified claim is versioned from a snapshot. Without one the
// version cannot be re-checked, so creating it is a refusal, not a warning.

const NOW = "2026-11-25T00:00:00Z";
const HASH = "a".repeat(64);

function claim(overrides: Partial<Claim> = {}): Claim {
  return {
    id: "clm_bind0001",
    text: "The limit of detection is 10 ng/mL.",
    status: "verified",
    confidence: 0.8,
    confidence_basis: "A",
    sources: [
      {
        kind: "paper",
        url: "https://example.org/paper",
        span: "the limit of detection was 10 ng/mL",
        accessed_at: NOW,
        snapshot_hash: HASH,
      },
    ],
    ...overrides,
  };
}

function withoutSnapshot(kind: Claim["sources"][number]["kind"] = "paper"): Claim {
  const built = claim();
  return {
    ...built,
    sources: [{ ...built.sources[0]!, kind, snapshot_hash: null }],
  };
}

test("an unbound verified claim cannot be versioned", () => {
  assert.throws(
    () => snapshotClaim(withoutSnapshot(), NOW),
    (error: unknown) => {
      assert.ok(error instanceof SnapshotRequiredError);
      assert.equal(error.code, "SNAPSHOT_REQUIRED");
      assert.equal(error.claim_id, "clm_bind0001");
      assert.equal(error.url, "https://example.org/paper");
      assert.match(error.message, /SNAPSHOT_REQUIRED/);
      return true;
    },
  );
});

test("an inferred claim may carry an unresolved source", () => {
  const inferred = withoutSnapshot();
  inferred.status = "inferred";
  const snapshot = snapshotClaim(inferred, NOW);
  assert.equal(snapshot.sources[0]?.snapshot_hash, null);
});

test("a verified claim bound to a snapshot is versioned", () => {
  const snapshot = snapshotClaim(claim(), NOW);
  assert.equal(snapshot.sources[0]?.snapshot_hash, HASH);
  assert.equal(snapshot.sources[0]?.span_hash?.length, 64);
});

test("the guard is per claim and names the source that is missing", () => {
  const bound = claim();
  const unbound = withoutSnapshot("web");
  assert.throws(
    () => requireSnapshots(unbound),
    /SNAPSHOT_REQUIRED: verified claim clm_bind0001 cites https:\/\/example\.org\/paper/,
  );
  assert.doesNotThrow(() => requireSnapshots(bound));
  assert.doesNotThrow(() =>
    requireSnapshots(claim({ status: "unknown", sources: [] })),
  );
});
