import test from "node:test";
import assert from "node:assert/strict";
import { Store } from "@latent/store";
import { createApplication } from "../src/application.js";
import type { Claim, Idea, Source } from "../src/index.js";
import type { Reconstructor } from "../src/ports.js";
import type { VerticalPack } from "../src/vertical.js";

/**
 * #26: a verified claim is bound to a source snapshot. Re-fetching the source
 * and finding different content must demote the claim, keep the previous
 * version readable, and write exactly one audit event naming both hashes.
 */

const NOW = "2026-12-08T00:00:00Z";
const IDEA = "idea_revalidate01";
const CLAIM = "clm_revalidate01";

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

function source(span: string, hash: string): Source {
  return {
    kind: "paper",
    url: "https://example.org/paper",
    title: null,
    span,
    snapshot_hash: hash.repeat(64),
    accessed_at: NOW,
  };
}

const SUPPORTING = source(
  "the limit of detection was 10 ng/mL",
  "a",
);

function seed(): { store: Store; app: ReturnType<typeof createApplication> } {
  const store = new Store(":memory:");
  const claim: Claim = {
    id: CLAIM,
    text: "The limit of detection is 10 ng/mL.",
    status: "verified",
    confidence: 0.8,
    confidence_basis: "B",
    verifier: "deterministic-span-v1",
    verified_at: NOW,
    sources: [SUPPORTING],
  };
  store.putIdea(
    {
      id: IDEA,
      version: 1,
      title: "an idea",
      one_liner: "one line",
      status: "developed",
      hypotheses: [
        {
          id: "hyp_revalidate",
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
  store.putClaims(IDEA, [claim], "local");
  const app = createApplication({
    store,
    reconstructor,
    vertical,
    clock: () => NOW,
  });
  return { store, app };
}

test("a changed source span demotes the claim and records both versions", async () => {
  const { store, app } = seed();
  const changed = source(
    "the limit of detection is not 10 ng/mL",
    "b",
  );

  const result = await app.recheckClaimSources(IDEA, CLAIM, [changed]);
  assert.equal(result.claim.status, "unsupported");
  assert.equal(result.changes.length, 1);
  assert.equal(result.changes[0]?.code, "SPAN_CHANGED");
  assert.equal(result.previous_status, "verified");
  assert.notEqual(result.old_hash, result.new_hash);

  const [stored] = store.listClaims(IDEA, "local");
  assert.ok(stored);
  assert.equal(stored.status, "unsupported");
  assert.equal(stored.sources[0]?.snapshot_hash, "b".repeat(64));

  const events = store
    .listEvents("local", IDEA)
    .filter((event) => event.type === "claim.demoted");
  assert.equal(events.length, 1, "a demotion is one audit event");
  const data = events[0]?.data as {
    claim_id?: string;
    old_hash?: string;
    new_hash?: string;
    previous_status?: string;
    status?: string;
    previous?: { status?: string; version?: string; sources?: unknown[] };
  };
  assert.equal(data.claim_id, CLAIM);
  assert.equal(data.old_hash, result.old_hash);
  assert.equal(data.new_hash, result.new_hash);
  assert.equal(data.previous_status, "verified");
  assert.equal(data.status, "unsupported");
  // The previous version is readable after the write, not only its hash.
  assert.equal(data.previous?.status, "verified");
  assert.equal(data.previous?.version, result.old_hash);
  assert.equal(data.previous?.sources?.length, 1);
});

test("unchanged sources do not write, re-verify or emit an event", async () => {
  const { store, app } = seed();
  const before = store.listEvents("local", IDEA).length;

  const result = await app.recheckClaimSources(IDEA, CLAIM, [SUPPORTING]);
  assert.deepEqual(result.changes, []);
  assert.equal(result.verification, null);
  assert.equal(result.claim.status, "verified");
  assert.equal(store.listEvents("local", IDEA).length, before);
  assert.equal(
    store.listEvents("local", IDEA).filter((event) => event.type === "claim.demoted").length,
    0,
  );
});

test("a changed snapshot hash with the same span stays verified but is recorded", async () => {
  const { store, app } = seed();
  const refreshed = source(SUPPORTING.span!, "c");

  const result = await app.recheckClaimSources(IDEA, CLAIM, [refreshed]);
  assert.equal(result.claim.status, "verified");
  assert.deepEqual(result.changes.map((change) => change.code), ["SNAPSHOT_CHANGED"]);
  assert.notEqual(result.verification, null);

  const events = store
    .listEvents("local", IDEA)
    .filter((event) => event.type === "claim.reverified");
  assert.equal(events.length, 1);
  const data = events[0]?.data as { old_hash?: string; new_hash?: string };
  assert.equal(data.old_hash, result.old_hash);
  assert.equal(data.new_hash, result.new_hash);
});
