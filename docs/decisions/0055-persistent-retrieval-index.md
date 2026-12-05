# 0055 — A retrieval index is a file, and its format version is the cache's contract

- Status: proposed (T2; a PASS at the tip is the gate)
- Date: 2026-12-05
- Issue: #171 (W3-01)
- Numbering: `0050` is `#404`'s gate-verdict record, `0051` calibration,
  `0052` the job state machine.

## Context

`LocalRetrievalIndex` is built in memory: `build()` embeds the whole corpus once
and holds the documents, the BM25 postings and the vectors in three maps. There is
no caller in `apps/`, so the cost is latent rather than paid — but the shape is
wrong for `#172` and anything after it: every process start re-embeds every
document, and a single added paper means rebuilding the entire index.

The card asks for a persistent, incremental index. Two questions had to be
answered, and both are recorded here rather than discovered in review:

1. Where does the file live — inside `packages/store`'s product database, or in
   its own SQLite file?
2. What happens when the stored data disagrees with the build that reads it?

## Decision

**1. The index is its own SQLite file** (default path chosen by the caller, e.g.
`data/runtime/retrieval.sqlite`; this record reads no environment variable, so a
caller cannot get a second implicit global). It is not a `packages/store`
migration.

- Retrieval must not depend on the product store: `packages/retrieval` depends
  only on `@latent/core` today, and a migration would make the index format part
  of the product schema, so a product migration and an embedding change would
  have to ship together forever.
- The file is a cache of embeddings. It can be deleted and rebuilt at any time,
  which a product database cannot. Keeping that property separate is what lets
  `rebuild()` be the recovery path.
- The cost is two files and two open handles. That is the trade this record
  accepts, and it is why `open()` fails closed instead of degrading to memory.

**2. The ranking is not reimplemented, and the FTS tokens come from one
tokenizer.** `PersistentRetrievalIndex` stores rows
and then assembles the *same* `LocalRetrievalIndex` through a new
`LocalRetrievalIndex.fromStored(documents, vectors, options)`, which takes vectors
it already has and never embeds. If the persistent layer grew its own scorer, the
two would drift and `search()` would mean something different depending on which
class a caller used. FTS5 is used for its proper job — candidate selection — and
the candidate set is applied to the shared ranking. The FTS columns store
`tokenize()` output rather than raw text, so the query tokens and the stored
tokens are decided by the same function: writing raw text let FTS5's `unicode61`
tokenizer decide what was matchable, and `5 mg` or a CJK title then matched in
memory and silently returned nothing from the file (review B1). The cost is that
`FORMAT_VERSION` moved to `2`, and a version-1 file rebuilds on open.

**3. `FORMAT_VERSION` is the index's contract; `expectedSchemaVersion` is the
caller's.** A stored `format_version` that is missing, older, newer or different
from what the caller expects **rebuilds**. An embedding cannot be migrated in
place, so a mismatch that tried to read row-by-row would mix vectors from two
providers and return confident nonsense. An `expectedSchemaVersion` this build
cannot write is refused with `IndexUnavailableError` rather than rebuilt: a rebuild
into `FORMAT_VERSION` would leave the same mismatch on the next open, so the
caller would re-embed the corpus on every start (review B2). Structural damage is different: a
document without a vector, or an FTS table whose row count disagrees with the
document count, is `IndexCorruptError` unless the caller passes
`repair: "rebuild"`. `throw` is the default because a caller that receives an
index must not be able to mistake a silently empty one for a healthy one.

**4. The stored vector width is part of the contract.** `dimension` is not a
friendly duplicate of the JSON: a file whose rows disagree is `IndexCorruptError`
on open, and an `upsert` whose provider returns a different width is
`IndexCorruptError` with `call rebuild()` before anything is written. A provider
change that keeps the width is undetectable, and the ADR says so rather than
implying the check is total (review B3). `search` maps the provider/query width
mismatch onto the same typed refusal, so the raw `vector dimensions differ` never
escapes from inside the ranking loop.

**5. `EmbeddingProvider` gains an optional `embedQuery`.** The card counts query
embeddings separately from corpus embeddings, and the old interface could not tell
them apart. A provider that treats a query like a document need not implement it;
one that uses a prefix (E5, BGE) must, and a real provider's query embedding is
often a different function from its document embedding. `LocalRetrievalIndex`
uses it when present and falls back to `embed([query])`.

**5. A document's identity is its id; its *content* identity is `doc_hash`.**
`upsert` skips a document whose `sha256(title, text, url, metadata)` is unchanged,
so re-indexing a corpus that did not change embeds nothing. Same content under a
different id is two documents, as the card's assumption says.

## Consequences

- `open()` is async because repair may need embeddings; everything else
  (`stats`, `delete`, `close`) is synchronous.
- An index file written by another build is not readable: `open` either rebuilds
  (version mismatch) or throws (structural damage). Both are loud.
- The FTS table is a candidate generator, not the truth: a document deleted from
  `retrieval_documents` but left in `retrieval_fts` shows up as a count mismatch
  and is repaired, not filtered silently.
- `rebuild()` re-embeds the whole corpus and is the only operation with that
  cost. It is the documented recovery path, not a routine step.
