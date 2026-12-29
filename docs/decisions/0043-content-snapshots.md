# 0043 — A snapshot is stored by its hash and re-hashed on read

- Status: accepted (T2; a PASS at the tip is the gate)
- Date: 2026-12-03
- Owner: HugoXK
- Issue: #174
- Decision owner: HugoXK (repository owner)

## Context

A claim points at a `snapshot_hash`, but nothing kept the text that hash
described and nothing checked it:

- `packages/core/src/snapshots.ts` had a `SnapshotStore` that answered from an
  in-memory `Map`; after a restart the hash named nothing at all.
- No code recomputed the hash on read, so a row (or a file) could drift and the
  brief would still cite the old hash. `grep -n "SNAPSHOT_HASH_MISMATCH"
  packages/store/src/index.ts` → 0 hits before this change.
- `data/` is a content-addressed directory by design
  ([architecture.md](../architecture.md) § Storage), but the SQLite store had no
  table for it, so a retrieved snapshot only existed for the life of the process.

This is the "a fake citation is a release blocker" rule (AGENTS.md rule 2) applied
to a source the tool fetched itself: a citation whose text can change under the
hash is not evidence.

## Decision

**Snapshots live in the store, keyed by the hash of their content, and a read
recomputes the hash. A mismatch is a typed refusal, not a warning.**

### The table

`SNAPSHOT_SCHEMA` appends to `MIGRATIONS`:

```sql
CREATE TABLE snapshots (
  hash TEXT PRIMARY KEY,
  content TEXT NOT NULL,
  url TEXT NOT NULL,
  title TEXT,
  fetched_at TEXT NOT NULL
);
```

The statement uses `CREATE TABLE IF NOT EXISTS`, so replaying it on a database
that already has the table is a no-op. `PRAGMA user_version` moves 6 → 7.
`putSnapshot()` is content addressed: the same
content stays one row whatever URL it came from, and the row id *is* the hash.
`listSnapshotHashes()` returns the keys in a stable order.

### A read verifies the hash

`getSnapshot(hash)` recomputes `sha256(content)` and compares it with the key. On
a mismatch it throws `SnapshotIntegrityError` with `code:
"SNAPSHOT_HASH_MISMATCH"` and both the recorded and the actual hash. Returning
the text anyway would let a stale row be cited as the snapshot the claim named;
failing closed is the only answer that keeps the hash meaningful.

### A hit and a claim version must name their snapshot

Two more surfaces were unbound and are not any more:

- `RetrievalHit.snapshot_hash` is now required. A document that has no snapshot
  is dropped **before** pagination and counted in
  `dropped_without_snapshot`, so a page of five does not quietly become three.
  The ingestion path already binds every corpus document, so a missing hash means
  the document did not come through ingestion.
- `snapshotClaim()` calls `requireSnapshots()` first. A `verified` claim whose
  source has no `snapshot_hash` throws `SNAPSHOT_REQUIRED`, naming the claim and
  the URL; an `inferred` or `unknown` claim may still carry an unresolved source,
  because it never claimed to be evidence. The version is what a later read
  re-checks, so a source that cannot be resolved from the first day makes the
  whole re-check theatre.

The durable read is `getSnapshot(hash)`: the store returns the exact stored text
or throws `SNAPSHOT_HASH_MISMATCH` when the content no longer hashes to its key.
`compileBrief` now takes an optional `resolveSnapshot`
(`packages/core/src/compiler.ts:30-57`, `resolveSnapshot`) and resolves every verified claim's
source hash through it (#762); `Application.compileBrief` passes the store's
`getSnapshot`. A missing row throws `SNAPSHOT_NOT_FOUND` naming the claim and
hash, and leaves no brief row or `brief.compiled` event; a direct caller without
a resolver keeps the previous pure behaviour.

## Alternatives

- **Keep the cache in memory and re-fetch on restart.** Rejected: a brief
  compiled yesterday must still compile today, and the point of the hash is that
  the bytes are recoverable.
- **Store the content in a file and keep the hash in SQLite.** Rejected for now:
  two places to keep atomic, and the content is small text. The object store stays
  the documented plan for blobs (audio, images); text snapshots fit a row.
- **Warn and return the content on a mismatch.** Rejected: a warning in a log is
  not a refusal, and the caller would compile a brief whose evidence does not
  match its hash.
- **Hash on write only.** Rejected: the drift this guards against happens on disk
  (a migration bug, a hand edit, a truncated copy), which is exactly the read
  path.

## Consequences

- The store gains one table and one version step; the tests that pin
  `schemaVersion()` move 6 → 7, and the test's v4 rewind drops the new table so
  the round trip stays exact. It is a test rewind, not a product rollback path.
- `SnapshotStore` (core) stays as the in-process implementation; the SQLite port
  is the durable one. A caller that mixes the two sees the same hash semantics.
- `invariants.ts` pins store line numbers, so adding the table moves two pins and
  `docs/invariants.md` is re-rendered from them.
- A read now costs one SHA-256 over the content. Fine for text; if snapshots grow
  to megabytes this becomes the argument for the object store below.

### Tier

T2 — a store table with a migration (`user_version` 6 → 7). It is not a frozen
path (ledger, verifier, gate engine, promotion rule), so owner approval beyond the
ADR review is not required.

## Risk and rollback

The migration is additive and nobody reads the new table until
`putSnapshot()`/`getSnapshot()` are called, so the change can land without a
broken intermediate state. Rows written by the new version keep their content if
the code is reverted; only the accessor disappears.

Rollback after a merge: revert the commit. The table is additive, so a forward
migration that drops it is only needed to reclaim space:
`DROP TABLE snapshots` and `PRAGMA user_version` back to 6. Dropping it destroys
every stored snapshot, so that is a decision, not a routine revert.

## Reconsider when

- Snapshot content outgrows a row (a PDF, an audio fetch): move the bytes to the
  content-addressed directory and keep `hash` + `path` here.
- A second writer appears; then the "one writer per database" rule needs the same
  atomicity treatment as ADR-0039.
