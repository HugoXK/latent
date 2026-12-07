import test from "node:test";
import assert from "node:assert/strict";
import {
  buildStoreIndex,
  documentsFromStore,
  STORE_CORPUS_LIMIT,
} from "../src/store-corpus.js";
import type { StoreCorpusSource } from "../src/store-corpus.js";
import type { Fragment } from "@latent/core";

/**
 * #356: the corpus is the newest `STORE_CORPUS_LIMIT` fragments, and the cut
 * used to be invisible. These tests pin the boundary — 200 is complete, 201 is
 * truncated — and pin that the dropped row is the oldest one, which is what the
 * store's `ORDER BY captured_at DESC, id DESC LIMIT ?` guarantees.
 */
function fakeStore(count: number): {
  source: StoreCorpusSource;
  asked: () => number[];
} {
  const fragments: Fragment[] = [];
  for (let i = 0; i < count; i += 1) {
    fragments.push({
      id: `frg_${String(i).padStart(4, "0")}`,
      // Newest first, matching the store's order; `frg_0000` is the newest.
      captured_at: new Date(Date.UTC(2026, 0, 1) + (count - i) * 1000).toISOString(),
      kind: "text",
      content: i === count - 1 ? "the oldest fragment mentions arsenic" : `filler ${i}`,
      privacy: "private",
    });
  }
  const calls: number[] = [];
  return {
    source: {
      listFragments(ownerId: string, limit = STORE_CORPUS_LIMIT) {
        assert.equal(ownerId, "local");
        calls.push(limit);
        return fragments.slice(0, limit);
      },
      listIdeas: (ownerId: string) => {
        assert.equal(ownerId, "local");
        return [];
      },
      listClaims: (_ideaId: string, ownerId: string) => {
        assert.equal(ownerId, "local");
        return [];
      },
    },
    asked: () => calls,
  };
}

test("a store of exactly the cap is complete and reads no extra row", () => {
  const { source, asked } = fakeStore(STORE_CORPUS_LIMIT);
  const { documents, truncated } = documentsFromStore(source, "local");
  assert.equal(documents.length, STORE_CORPUS_LIMIT);
  assert.equal(truncated, false);
  assert.deepEqual(asked(), [STORE_CORPUS_LIMIT + 1]);
});

test("a store one past the cap reports truncated and drops the oldest", () => {
  const { source } = fakeStore(STORE_CORPUS_LIMIT + 1);
  const { documents, truncated } = documentsFromStore(source, "local");
  assert.equal(truncated, true);
  assert.equal(documents.length, STORE_CORPUS_LIMIT);
  const ids = new Set(documents.map((d) => d.id));
  const cut = `fragment:frg_${String(STORE_CORPUS_LIMIT).padStart(4, "0")}`;
  assert.equal(ids.has(cut), false);
  assert.equal(ids.has("fragment:frg_0000"), true);
  assert.equal(
    documents.some((d) => d.text.includes("arsenic")),
    false,
    "the cut fragment is the only arsenic document, so it cannot be indexed",
  );
});

test("buildStoreIndex carries the flag with the index", async () => {
  const { source } = fakeStore(STORE_CORPUS_LIMIT + 1);
  const built = await buildStoreIndex(source, "local");
  assert.notEqual(built.index, null);
  assert.equal(built.truncated, true);

  const complete = await buildStoreIndex(fakeStore(3).source, "local");
  assert.notEqual(complete.index, null);
  assert.equal(complete.truncated, false);
});

test("an empty store builds no index and is not truncated", async () => {
  const built = await buildStoreIndex(fakeStore(0).source, "local");
  assert.equal(built.index, null);
  assert.equal(built.truncated, false);
});
