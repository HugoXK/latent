# Retrieval

- Status: implemented (local)
- Date: 2026-11-26
- Owner: HugoXK

The first retrieval layer is a **local hybrid index**: BM25, an embedding provider
and reciprocal rank fusion. It is deterministic and offline by default, and it
implements the `SearchProvider` port from the core.

## Components

- [`bm25.ts`](../packages/retrieval/src/bm25.ts) — a BM25 index with configurable
  `k1` and `b`; the title is weighted twice.
- [`embeddings.ts`](../packages/retrieval/src/embeddings.ts) —
  `HashingEmbeddingProvider` (deterministic, offline) and
  `HttpEmbeddingProvider` (OpenAI-compatible `/embeddings`, tested with a fake).
- [`rerank.ts`](../packages/retrieval/src/rerank.ts) — reciprocal rank fusion.
- [`index.ts`](../packages/retrieval/src/index.ts) — `LocalRetrievalIndex`, the
  `SearchProvider` implementation.

## Embeddings

The default `HashingEmbeddingProvider` is a feature-hashing vector: it is
deterministic and offline, but it is **lexical, not semantic**. It exists so the
index can be built and tested without a provider. Pass `HttpEmbeddingProvider`
for a real embedding model; the tests inject `fetchImpl` and make no network call.

## Filters

`RetrievalQuery.filters` is an exact metadata match:

```ts
await index.searchDetailed({
  text: "pathogen detection",
  filters: { bsl: 2, village: "Diagnostics" },
});
```

Range filters (year, BSL) are a later item. The metadata keys are open so a new
vertical can add `kind`, `host` or a domain-specific field without a core change.

## Recall

The test suite has a fixed query set over an illustrative corpus and asserts
**recall@3 ≥ 0.8**. The corpus is small on purpose: it catches a broken tokenizer,
a filter bug or a ranking regression, not a domain-wide quality claim. A real
corpus is ingested in #39 and the replay harness (#16) is the end-to-end judge.

## Limitations

- The default embedding is lexical; semantic recall needs the HTTP adapter.
- The index is rebuilt from a document array; persistence and snapshot manifests
  are #34.
- No learned reranker yet; reciprocal rank fusion is deliberately simple and
  auditable.

## No match, weak evidence and the score floor (#172)

`searchDetailed()` used to answer every query: the vector layer cosine-ranks
*every* document, so a query the corpus says nothing about came back as a full
page of hits, and the caller could not tell "no evidence" from "weak evidence".

Two rules now decide what counts as a hit:

1. **A document is evidence only when it covers a distinctive query token.** A
   token carried by more than half the documents (`in`, `the` after the stopword
   list) says nothing about relevance. `tokens` are filtered to the distinctive
   ones; if every token is common, all of them are used.
2. **The score is coverage scaled by similarity**, in `[0, 1]`:
   `coverage * (0.5 + 0.5 * cosine)`. Coverage alone would rate a document that
   repeats one query word as strong; cosine alone is carried by a shared common
   word.

`searchEvidence(query)` returns the classification:

| field | meaning |
|---|---|
| `hits` | score ≥ the floor — sufficient evidence |
| `weak` | `0 < score < floor` — the corpus mentions it, weakly |
| `no_match` | `hits` is empty |
| `evidence_sufficiency` | `sufficient` \| `weak` \| `none` |
| `dropped_without_snapshot` | ranked candidates thrown away because they name no snapshot (#174) |

The floor defaults to `0.15` and is configurable per index
(`LocalRetrievalIndex.build(..., { minScore })`) or per query
(`{ text, minScore }`), and `LATENT_RETRIEVAL_MIN_SCORE` sets the default for a
process. A malformed value is a refusal (`minScoreFromEnv()`), not a silent
`0`: a gate that quietly turns itself off is worse than one that fails.

A query of stopwords only, or a filter that excludes every document, is
`no_match: true` with `evidence_sufficiency: "none"` — not an error and not a
page of irrelevant hits.

## A hit must name its snapshot (#174)

Every `RetrievalHit` carries `snapshot_hash`. A document that has none is dropped
**before** the result is paginated, and the drop is counted in
`dropped_without_snapshot`, so a page of five does not silently become three. A
quote nobody can re-read is not evidence; the ingestion path already binds every
corpus document to a snapshot, so a missing hash means the document did not come
through ingestion.

`search(query, limit)` is the port-compatible call and applies the floor as well:
below-floor candidates are not returned. `search(query, { limit, minScore })` takes
an explicit floor for one call. `searchDetailed` stays the raw ranking for a
caller that wants to classify the results itself.

## Where the corpus comes from (#172 exposure)

The library can classify evidence; this section is the surface that exposes it.
`POST /v1/retrieval/search` (body `{query, minScore?}`) and
`latent search <query...> [--min-score 0..1]` both call `searchEvidence()` over
one corpus: the store's own fragments, plus the claims attached to their ideas.

The index is built **in process** — once per server, once per CLI command — and
never written to disk. Persisting or incrementally maintaining it is #171's
card; this one deliberately does not. A document's snapshot hash is the hash of
the text the store holds, so a hit still names the text it was read from
(#174).

An empty corpus is not an error: it is `evidence_sufficiency: "none"`, exactly
like a query the corpus says nothing about. The CLI prints one line for it —
`No evidence found for this query` — and exits `0`, because "no evidence" is the
honest answer and a failure exit would make a script treat it as broken.

The corpus is capped: one build reads the newest `STORE_CORPUS_LIMIT` (200)
fragments, so a store past the cap would answer `none` about a fragment it never
read. The cap is declared instead of implied — every answer carries
`corpus_truncated`, `true` exactly when the store held more than the index read.
The CLI prints
`Corpus truncated to the newest 200 fragments; older fragments were not searched.`
before any result when the flag is set, so a person is not told "no evidence" by
a corpus that did not look. An empty index (`null`) is not cached: the next
search re-reads the store, while a built index stays for the process. The cut is
by recency, so the oldest fragment is the first to leave the corpus; a persistent
index (#171) is what removes the ceiling.

`--min-score` takes a plain decimal in `[0, 1]` — digits with an optional
fractional part. `--min-score=`, whitespace, an exponent, a hex prefix, a signed
value or a bare flag is `USAGE` with exit `1`; `Number("")` and `Number(true)`
are not accepted as floors.
