import test from "node:test";
import assert from "node:assert/strict";
import { hashContent } from "@latent/core";
import { LocalRetrievalIndex } from "../src/index.js";
import type { EmbeddingProvider, RetrievalDocument } from "../src/index.js";

// #174 AC3: a retrieval hit must name the snapshot its text came from. A
// document with no snapshot is not a hit — it is a quote nobody can re-read —
// so the hit is dropped and counted instead of returned.

const embed: EmbeddingProvider = {
  name: "test-embedding",
  async embed(texts) {
    return texts.map((text) => [
      text.includes("arsenic") ? 1 : 0,
      text.includes("lead") ? 1 : 0,
      text.length % 7,
    ]);
  },
};

function doc(
  id: string,
  text: string,
  snapshot_hash?: string,
): RetrievalDocument {
  return {
    id,
    title: id,
    text,
    url: `https://example.org/${id}`,
    metadata: {},
    ...(snapshot_hash === undefined ? {} : { snapshot_hash }),
  };
}

test("a hit without a snapshot is dropped and counted", async () => {
  const index = await LocalRetrievalIndex.build(
    [
      doc("doc_bound", "arsenic in drinking water", hashContent("arsenic")),
      doc("doc_unbound", "arsenic in well water"),
    ],
    { embedding: embed },
  );
  const evidence = await index.searchEvidence({ text: "arsenic water" });
  assert.deepEqual(
    evidence.hits.map((hit) => hit.id),
    ["doc_bound"],
    "an unbound document is not evidence",
  );
  assert.equal(evidence.dropped_without_snapshot, 1);
  assert.equal(evidence.hits[0]?.snapshot_hash, hashContent("arsenic"));
});

test("a dropped candidate does not shrink the page", async () => {
  const index = await LocalRetrievalIndex.build(
    [
      // The unbound document ranks first on every signal: same text, no hash.
      doc("doc_unbound", "arsenic arsenic arsenic"),
      doc("doc_bound", "arsenic in drinking water", hashContent("arsenic")),
    ],
    { embedding: embed },
  );
  const evidence = await index.searchEvidence({ text: "arsenic", limit: 1 });
  assert.deepEqual(evidence.hits.map((hit) => hit.id), ["doc_bound"]);
  assert.equal(evidence.dropped_without_snapshot, 1);
});

test("the port search refuses an unbound hit too", async () => {
  const index = await LocalRetrievalIndex.build(
    [
      doc("doc_bound", "lead in soil", hashContent("lead")),
      doc("doc_unbound", "lead in dust"),
    ],
    { embedding: embed },
  );
  const hits = await index.search("lead", 5);
  assert.deepEqual(hits.map((hit) => hit.id), ["doc_bound"]);
});

test("every hit carries the hash of the text it quotes", async () => {
  const content = "a paper strip detects arsenic in drinking water";
  const index = await LocalRetrievalIndex.build([doc("doc_one", content, hashContent(content))], {
    embedding: embed,
  });
  const evidence = await index.searchEvidence({ text: "arsenic strip" });
  const hit = evidence.hits[0];
  assert.ok(hit);
  assert.equal(hashContent(content), hit.snapshot_hash);
  assert.equal(evidence.dropped_without_snapshot, 0);
});
