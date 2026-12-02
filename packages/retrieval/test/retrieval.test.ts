import test from "node:test";
import assert from "node:assert/strict";
import { Bm25Index, LocalRetrievalIndex, tokenize } from "../src/index.js";
import { hashContent } from "@latent/core";
import type { RetrievalDocument } from "../src/index.js";

// #174: a retrieval hit must name the snapshot its text came from.
function withSnapshot(
  document: Omit<RetrievalDocument, "snapshot_hash">,
): RetrievalDocument {
  return { ...document, snapshot_hash: hashContent(document.text) };
}

const documents: RetrievalDocument[] = [
  {
    id: "doc_arsenic",
    title: "Arsenic whole-cell biosensor",
    text: "arsenic responsive repressor fluorescence E. coli soil field",
    url: "https://example.org/arsenic",
    metadata: { village: "Diagnostics", year: 2019, bsl: 1, host: "E. coli" },
  },
  {
    id: "doc_paper",
    title: "Colorimetric paper strip for arsenic",
    text: "colorimetric paper strip water sample naked eye field",
    url: "https://example.org/paper",
    metadata: { village: "Diagnostics", year: 2020, bsl: 1, host: "cell-free" },
  },
  {
    id: "doc_soil",
    title: "Soil metagenome sequencing",
    text: "soil metagenome sequencing microbial community",
    url: "https://example.org/soil",
    metadata: {
      village: "Foundational Advance",
      year: 2021,
      bsl: 1,
      host: "E. coli",
    },
  },
  {
    id: "doc_rna",
    title: "RNA thermosensor",
    text: "RNA thermosensor temperature control",
    url: "https://example.org/rna",
    metadata: {
      village: "Foundational Advance",
      year: 2020,
      bsl: 1,
      host: "E. coli",
    },
  },
  {
    id: "doc_pathogen",
    title: "CRISPR pathogen detection",
    text: "CRISPR pathogen detection clinical sample",
    url: "https://example.org/pathogen",
    metadata: { village: "Diagnostics", year: 2022, bsl: 2, host: "E. coli" },
  },
].map(withSnapshot);

const index = await LocalRetrievalIndex.build(documents);

test("bm25 + vector rank the arsenic document first", async () => {
  const hits = await index.searchDetailed({ text: "arsenic biosensor", limit: 3 });
  assert.equal(hits[0]?.id, "doc_arsenic");
});

test("metadata filters are exact", async () => {
  const hits = await index.searchDetailed({
    text: "pathogen detection",
    filters: { bsl: 2 },
    limit: 5,
  });
  assert.deepEqual(
    hits.map((hit) => hit.id),
    ["doc_pathogen"],
  );
});

test("the SearchProvider port returns SearchHit", async () => {
  const hits = await index.search("paper strip", 3);
  assert.equal(hits[0]?.id, "doc_paper");
  assert.ok((hits[0]?.snippet.length ?? 0) > 0);
});

test("recall@3 on a fixed query set", async () => {
  const queries = [
    { text: "arsenic biosensor", expected: "doc_arsenic" },
    { text: "colorimetric paper strip", expected: "doc_paper" },
    { text: "soil metagenome", expected: "doc_soil" },
    { text: "RNA thermosensor", expected: "doc_rna" },
    { text: "CRISPR pathogen", expected: "doc_pathogen" },
  ];
  let found = 0;
  for (const query of queries) {
    const hits = await index.searchDetailed({ text: query.text, limit: 3 });
    if (hits.some((hit) => hit.id === query.expected)) found += 1;
  }
  assert.ok(found / queries.length >= 0.8);
});

test("the index is deterministic", async () => {
  const left = await LocalRetrievalIndex.build(documents);
  const right = await LocalRetrievalIndex.build(documents);
  const a = await left.searchDetailed({ text: "arsenic biosensor", limit: 3 });
  const b = await right.searchDetailed({ text: "arsenic biosensor", limit: 3 });
  assert.deepEqual(
    a.map((hit) => hit.id),
    b.map((hit) => hit.id),
  );
});

// #173: tokenizer contract. CJK queries must reach CJK documents, `not` must
// score like any other term, and a number plus its unit must not be split.
const chineseDocuments: RetrievalDocument[] = [
  {
    id: "doc_zh",
    title: "抑制蛋白质合成",
    text: "抑制蛋白质合成在大肠杆菌中完成",
    url: "https://example.org/zh",
    metadata: { language: "zh" },
  },
].map(withSnapshot);

test("a Chinese query finds a Chinese document through BM25", async () => {
  const chinese = await LocalRetrievalIndex.build(chineseDocuments);
  const hits = await chinese.searchDetailed({ text: "抑制蛋白质", limit: 1 });
  assert.equal(hits[0]?.id, "doc_zh");
  assert.ok((hits[0]?.bm25 ?? 0) > 0, "the hit must carry lexical evidence");
});

test("an unrelated Chinese query has no lexical match", async () => {
  // No-match thresholding is #172, so the negative half is asserted on the
  // lexical layer: `searchDetailed` always has a vector candidate (every
  // document gets a cosine rank), which is why `bm25` must be 0 here.
  const bm25 = new Bm25Index(
    chineseDocuments.map((document) => ({
      id: document.id,
      tokens: [...tokenize(document.title), ...tokenize(document.text)],
    })),
  );
  assert.equal(bm25.score(tokenize("完全无关的检索词")).size, 0);

  const chinese = await LocalRetrievalIndex.build(chineseDocuments);
  const hits = await chinese.searchDetailed({
    text: "完全无关的检索词",
    limit: 5,
  });
  for (const hit of hits) {
    assert.equal(hit.bm25, 0, "a fused hit must carry no lexical evidence");
  }
});

test("negation changes the ranking and the BM25 score is not a tie", async () => {
  const negation = await LocalRetrievalIndex.build(
    [
      {
        id: "doc_affirm",
        title: "inhibits protein synthesis",
        text: "",
        url: "https://example.org/affirm",
        metadata: {},
      },
      {
        id: "doc_negated",
        title: "not inhibits protein synthesis",
        text: "",
        url: "https://example.org/negated",
        metadata: {},
      },
    ].map(withSnapshot),
  );
  const hits = await negation.searchDetailed({ text: "not inhibits", limit: 2 });
  assert.equal(hits[0]?.id, "doc_negated");
  const negated = hits.find((hit) => hit.id === "doc_negated");
  const affirm = hits.find((hit) => hit.id === "doc_affirm");
  assert.ok(
    (negated?.bm25 ?? 0) > (affirm?.bm25 ?? 0),
    `expected ${negated?.bm25} > ${affirm?.bm25}`,
  );
});

test("a number plus its unit does not match a different dose", async () => {
  const document: RetrievalDocument = {
    id: "doc_ten",
    title: "dose 10 mg",
    text: "",
    url: "https://example.org/ten",
    metadata: {},
    snapshot_hash: hashContent("dose 10 mg"),
  };
  const bm25 = new Bm25Index([
    {
      id: document.id,
      tokens: [...tokenize(document.title), ...tokenize(document.text)],
    },
  ]);
  assert.equal(bm25.score(tokenize("5 mg")).size, 0);

  const doses = await LocalRetrievalIndex.build([document]);
  const hits = await doses.searchDetailed({ text: "5 mg", limit: 5 });
  for (const hit of hits) {
    assert.equal(hit.bm25, 0, "5 mg must not match the 10 mg document");
  }
});
