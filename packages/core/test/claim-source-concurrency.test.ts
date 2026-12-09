import test from "node:test";
import assert from "node:assert/strict";
import { createApplication } from "../src/index.js";
import { TemplateReconstructor } from "../../adapters/src/index.js";
import type { Claim } from "../src/index.js";
import { Store } from "@latent/store";
import { igem } from "@latent/vertical-igem";

/**
 * `#546` finding 1 — two claim-source attaches started together must both land.
 *
 * `attachClaimSource` reads the claim, awaits the verifier outside the store
 * transaction (deliberately: holding a SQLite write across an await would block
 * every other writer), then writes `result.claim` read-modify-write. Two attaches
 * that overlap in that window both judge the same snapshot, and the second
 * `putClaims` overwrites the first. If the one that loses the race holds the
 * veto, the stored claim ends `verified` with a single source and the
 * `claim.source_added` of the dropped source points at a row that no longer
 * holds it.
 *
 * The test resolves two attaches through `Promise.all` against one in-memory
 * store, with a supporting span and a vetoing span, and asserts the merged claim:
 * `contradicted`, both sources present, the contradiction naming the vetoing
 * source, one `claim.source_added` per attach and exactly one `claim.contradicted`.
 */

const NOW = "2026-12-08T00:00:00Z";

function spanHashless(span: string): string {
  // 64 hex characters; the attach path only requires the shape.
  return span.length.toString(16).padStart(64, "0");
}

test("#546 a veto concurrent with a support is not dropped by the second write", async () => {
  const store = new Store(":memory:");
  const app = createApplication({
    store,
    reconstructor: new TemplateReconstructor(),
    vertical: igem,
  });
  try {
    const fragment = app.capture("soil biosensor for arsenic");
    const developed = await app.develop(fragment.id);
    const stored = store.listClaims(developed.idea.id, "local");
    const first = stored[0] as Claim;
    // Grade C is refused by the schema on the way to `verified`; grade B exercises
    // the promotion this test is about.
    const claim: Claim = {
      ...first,
      text: "The limit of detection is 10 ng/mL.",
      confidence_basis: "B",
      sources: [],
    };
    store.putClaims(developed.idea.id, [claim], "local");

    const supports = claim.text;
    const vetoes = "the limit of detection is not 10 ng/mL";

    const [a, b] = await Promise.all([
      app.attachClaimSource(developed.idea.id, claim.id, {
        kind: "web",
        url: "https://example.org/support",
        span: supports,
        snapshot_hash: spanHashless("support"),
      }),
      app.attachClaimSource(developed.idea.id, claim.id, {
        kind: "web",
        url: "https://example.org/veto",
        span: vetoes,
        snapshot_hash: spanHashless("veto"),
      }),
    ]);
    assert.ok(a && b, "both attaches resolved");

    const after = store.listClaims(developed.idea.id, "local")[0] as Claim;
    assert.equal(after.status, "contradicted", `status after both attaches: ${after.status}`);
    assert.equal(after.sources.length, 2, `sources: ${after.sources.length}`);
    const urls = after.sources.map((source) => source.url).sort();
    assert.deepEqual(urls, ["https://example.org/support", "https://example.org/veto"]);
    assert.ok(
      (after.contradictions ?? []).some((item) => item.url === "https://example.org/veto"),
      `contradictions: ${JSON.stringify(after.contradictions)}`,
    );

    const types = store.listEvents("local", developed.idea.id).map((event) => event.type);
    assert.equal(
      types.filter((type) => type === "claim.source_added").length,
      2,
      `claim.source_added events: ${types.filter((t) => t === "claim.source_added").length}`,
    );
    assert.equal(
      types.filter((type) => type === "claim.contradicted").length,
      1,
      `claim.contradicted events: ${types.filter((t) => t === "claim.contradicted").length}`,
    );
  } finally {
    store.close();
  }
});

/**
 * `#546` — `rejudgeClaim` is the same lost update through the other door: it read
 * a claim, awaited the verifier and then wrote the result of that snapshot, so a
 * source attached in the window was dropped by the re-judge. It now takes the
 * same compare-and-retry loop as `attachClaimSource`.
 */
test("#546 a re-judge racing an attach does not drop the attached source", async () => {
  const store = new Store(":memory:");
  const app = createApplication({
    store,
    reconstructor: new TemplateReconstructor(),
    vertical: igem,
  });
  try {
    const fragment = app.capture("soil biosensor for arsenic");
    const developed = await app.develop(fragment.id);
    const stored = store.listClaims(developed.idea.id, "local");
    const first = stored[0] as Claim;
    const claim: Claim = {
      ...first,
      text: "The limit of detection is 10 ng/mL.",
      status: "inferred",
      confidence_basis: "B",
      sources: [
        {
          kind: "web",
          url: "https://example.org/veto",
          title: null,
          span: "the limit of detection is not 10 ng/mL",
          snapshot_hash: spanHashless("veto"),
          accessed_at: NOW,
        },
      ],
      contradictions: [],
      verifier: null,
      verified_at: null,
    };
    store.putClaims(developed.idea.id, [claim], "local");

    // The attach is started first so it reads the inferred row, then the
    // re-judge reads the same row and would have written over it.
    await Promise.all([
      app.attachClaimSource(developed.idea.id, claim.id, {
        kind: "web",
        url: "https://example.org/support",
        span: claim.text,
        snapshot_hash: spanHashless("support"),
      }),
      app.rejudgeClaim(developed.idea.id, claim.id),
    ]);

    const after = store.listClaims(developed.idea.id, "local")[0] as Claim;
    assert.equal(after.sources.length, 2, `sources: ${after.sources.length}`);
    assert.equal(after.status, "contradicted", `status: ${after.status}`);
    assert.ok(
      (after.contradictions ?? []).some((item) => item.url === "https://example.org/veto"),
      `contradictions: ${JSON.stringify(after.contradictions)}`,
    );
  } finally {
    store.close();
  }
});

/**
 * `#546` on `verifyIdea`. It reads the ledger through `verifiedClaims`, awaits
 * the verifier and then writes every claim it read, so a source attached in
 * that window used to be written away and the attach's transition was reported
 * as the verify's own. The write now compares the ledger with the rows the
 * verifier judged and retries; `changed` is read from those rows.
 *
 * The concurrent write is injected at the transaction boundary — the window the
 * verifier await creates — so the assertion does not depend on which of two
 * promises the event loop runs first.
 */
test("#546 a verify racing an attach keeps the source and does not claim its move", async () => {
  const store = new Store(":memory:");
  const app = createApplication({
    store,
    reconstructor: new TemplateReconstructor(),
    vertical: igem,
  });
  try {
    const fragment = app.capture("soil biosensor for arsenic");
    const developed = await app.develop(fragment.id);
    const [first] = store.listClaims(developed.idea.id, "local");
    assert.ok(first);
    const supporting = {
      kind: "web" as const,
      url: "https://example.org/support",
      title: null,
      span: "the limit of detection is 10 ng/mL",
      snapshot_hash: spanHashless("support"),
      accessed_at: NOW,
    };
    const claim: Claim = {
      ...first,
      text: "The limit of detection is 10 ng/mL.",
      status: "inferred",
      confidence_basis: "B",
      sources: [supporting],
      contradictions: [],
      verifier: null,
      verified_at: null,
    };
    store.putClaims(developed.idea.id, [claim], "local");

    const added = {
      ...supporting,
      url: "https://example.org/second",
      snapshot_hash: spanHashless("second"),
    };
    const original = store.transaction;
    let injected = false;
    store.transaction = function <T>(this: Store, fn: () => T): T {
      if (!injected) {
        injected = true;
        const [row] = store.listClaims(developed.idea.id, "local");
        assert.ok(row);
        store.putClaims(
          developed.idea.id,
          [
            {
              ...row,
              status: "verified",
              verifier: "deterministic-span-v1",
              verified_at: NOW,
              sources: [...row.sources, added],
            },
          ],
          "local",
        );
      }
      return original.call(store, fn as never) as T;
    } as unknown as typeof store.transaction;

    const result = await app.verifyIdea(developed.idea.id);

    const stored = store
      .listClaims(developed.idea.id, "local")
      .find((item) => item.id === claim.id);
    assert.ok(stored);
    assert.equal(stored.sources.length, 2, `sources: ${stored.sources.length}`);
    assert.deepEqual(
      stored.sources.map((item) => item.url).sort(),
      ["https://example.org/second", "https://example.org/support"],
    );
    assert.equal(stored.status, "verified");
    assert.equal(
      result.changed.some((entry) => entry.id === claim.id),
      false,
      `changed: ${JSON.stringify(result.changed)}`,
    );
  } finally {
    store.close();
  }
});
