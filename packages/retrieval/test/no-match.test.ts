import test from "node:test";
import assert from "node:assert/strict";
import {
  DEFAULT_MIN_SCORE,
  LocalRetrievalIndex,
  minScoreFromEnv,
} from "../src/index.js";
import { hashContent } from "@latent/core";
import type { EmbeddingProvider, RetrievalDocument } from "../src/index.js";

// #174: a hit without a snapshot is not evidence, so a test document needs one.
function withSnapshot(
  document: Omit<RetrievalDocument, "snapshot_hash">,
): RetrievalDocument {
  return { ...document, snapshot_hash: hashContent(document.text) };
}

// #172: retrieval used to answer every query. The vector layer cosine-ranks
// every document, so a zero-overlap query came back with a full page of hits and
// the caller could not tell "no evidence" from "weak evidence".

const documents: RetrievalDocument[] = [
  {
    id: "doc_arsenic",
    title: "arsenic biosensor",
    text: "a paper strip detects arsenic in drinking water",
    url: "https://example.org/arsenic",
    metadata: { vertical: "igem" },
  },
  {
    id: "doc_lead",
    title: "lead detection",
    text: "a whole-cell sensor reports lead in soil",
    url: "https://example.org/lead",
    metadata: { vertical: "igem" },
  },
].map(withSnapshot);

test("a zero-overlap query returns no hits", async () => {
  const index = await LocalRetrievalIndex.build(documents);
  const evidence = await index.searchEvidence({ text: "the weather in Shanghai" });
  assert.deepEqual(
    evidence.hits.map((hit) => hit.id),
    [],
    "a query the corpus says nothing about must not return documents",
  );
  assert.equal(evidence.no_match, true);
  // The hashing embedding provider is lexical feature hashing over 128
  // dimensions, so an unrelated query can still leave a sub-floor cosine from a
  // hash collision. That is precisely what the floor is for: it lands in `weak`
  // or nowhere, never in `hits`.
  assert.equal(evidence.hits.length, 0);
  for (const hit of evidence.weak) {
    assert.ok(
      hit.score < DEFAULT_MIN_SCORE,
      `weak hit ${hit.id} must be below the floor, got ${hit.score}`,
    );
  }
});

test("a zero-overlap query in another script returns no hits", async () => {
  const index = await LocalRetrievalIndex.build([
    {
      id: "doc_zh",
      title: "抑制蛋白质合成",
      text: "抑制蛋白质合成在大肠杆菌中完成",
      url: "https://example.org/zh",
      metadata: { language: "zh" },
    },
  ]);
  const evidence = await index.searchEvidence({ text: "完全无关的检索词" });
  assert.deepEqual(evidence.hits.map((hit) => hit.id), []);
  assert.equal(evidence.evidence_sufficiency, "none");
});

test("a stopword-only query is no match, not an error", async () => {
  const index = await LocalRetrievalIndex.build(documents);
  const evidence = await index.searchEvidence({ text: "the and was" });
  assert.deepEqual(evidence.hits, []);
  assert.equal(evidence.no_match, true);
  assert.equal(evidence.evidence_sufficiency, "none");
});

test("a filter that excludes every document is no match", async () => {
  const index = await LocalRetrievalIndex.build(documents);
  const evidence = await index.searchEvidence({
    text: "arsenic biosensor",
    filters: { vertical: "no-such-vertical" },
  });
  assert.deepEqual(evidence.hits, []);
  assert.equal(evidence.no_match, true);
  assert.equal(evidence.evidence_sufficiency, "none");
});

test("a matching query is sufficient, ordered and scored in [0, 1]", async () => {
  const index = await LocalRetrievalIndex.build(documents);
  const evidence = await index.searchEvidence({ text: "arsenic biosensor" });
  assert.equal(evidence.no_match, false);
  assert.equal(evidence.evidence_sufficiency, "sufficient");
  assert.equal(evidence.hits[0]?.id, "doc_arsenic");
  for (const hit of evidence.hits) {
    assert.ok(
      hit.score >= 0 && hit.score <= 1,
      `score ${hit.score} must be normalised to [0, 1]`,
    );
  }
  const scores = evidence.hits.map((hit) => hit.score);
  assert.deepEqual(
    [...scores].sort((left, right) => right - left),
    scores,
    "hits must come back in descending score order",
  );
  assert.ok((evidence.hits[0]?.score ?? 0) > DEFAULT_MIN_SCORE);
});

// A hand-built embedding lets a test pin an exact cosine instead of depending on
// the hashing provider. `arsenic` is a distinctive query token that doc_arsenic
// covers, and the pinned cosine 0.05 makes it a weak rather than a strong match.
const vectors = new Map<string, number[]>([
  [
    "arsenic biosensor\na paper strip detects arsenic in drinking water",
    [1, 0, 0],
  ],
  ["lead detection\na whole-cell sensor reports lead in soil", [0, 1, 0]],
  ["arsenic", [0.05, 0, 0.99875]],
]);
const pinnedEmbedding: EmbeddingProvider = {
  name: "pinned",
  embed: async (texts) => texts.map((text) => vectors.get(text) ?? [0, 0, 1]),
};

test("a hit below the floor is weak, not a hit", async () => {
  const index = await LocalRetrievalIndex.build(documents, {
    embedding: pinnedEmbedding,
  });
  const evidence = await index.searchEvidence({ text: "arsenic", minScore: 0.6 });
  assert.deepEqual(evidence.hits, [], "0.525 is below the 0.6 floor");
  assert.deepEqual(
    evidence.weak.map((hit) => hit.id),
    ["doc_arsenic"],
  );
  const weakScore = evidence.weak[0]?.score ?? 0;
  assert.ok(
    Math.abs(weakScore - 0.525) < 1e-6,
    `coverage 1 scaled by (0.5 + 0.5 * 0.05) is 0.525, got ${weakScore}`,
  );
  assert.equal(evidence.no_match, true);
  assert.equal(evidence.evidence_sufficiency, "weak");
});

test("a lower floor turns the same weak hit into a hit", async () => {
  const index = await LocalRetrievalIndex.build(documents, {
    embedding: pinnedEmbedding,
    minScore: 0.1,
  });
  const evidence = await index.searchEvidence({ text: "arsenic" });
  assert.deepEqual(
    evidence.hits.map((hit) => hit.id),
    ["doc_arsenic"],
  );
  assert.deepEqual(evidence.weak, []);
  assert.equal(evidence.evidence_sufficiency, "sufficient");
  assert.equal(index.minScore, 0.1);
});

test("a query floor overrides the index floor", async () => {
  const index = await LocalRetrievalIndex.build(documents, {
    embedding: pinnedEmbedding,
    minScore: 0.1,
  });
  const weak = await index.searchEvidence({ text: "arsenic", minScore: 0.6 });
  assert.equal(weak.evidence_sufficiency, "weak");
  const strong = await index.searchEvidence({ text: "arsenic", minScore: 0.5 });
  assert.equal(strong.evidence_sufficiency, "sufficient");
});

test("the floor defaults to 0.15 and LATENT_RETRIEVAL_MIN_SCORE overrides it", () => {
  assert.equal(DEFAULT_MIN_SCORE, 0.15);
  assert.equal(minScoreFromEnv({}), 0.15);
  assert.equal(minScoreFromEnv({ LATENT_RETRIEVAL_MIN_SCORE: "" }), 0.15);
  assert.equal(minScoreFromEnv({ LATENT_RETRIEVAL_MIN_SCORE: "0.4" }), 0.4);
  assert.equal(minScoreFromEnv({ LATENT_RETRIEVAL_MIN_SCORE: "0" }), 0);
  assert.throws(
    () => minScoreFromEnv({ LATENT_RETRIEVAL_MIN_SCORE: "high" }),
    /LATENT_RETRIEVAL_MIN_SCORE must be a number between 0 and 1, got "high"/,
  );
  assert.throws(
    () => minScoreFromEnv({ LATENT_RETRIEVAL_MIN_SCORE: "1.5" }),
    /must be a number between 0 and 1/,
  );
});
