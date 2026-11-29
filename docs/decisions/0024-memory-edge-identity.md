# 0024 — Memory edges: stable identity, source provenance, connectivity/semantic split

- Status: accepted (T2; review at the tip is the gate)
- Date: 2026-11-30
- Owner: HugoXK
- Issue: #198

## Context

`developEdges()` minted a fresh random id on every call, so running `develop`
twice over the same idea wrote duplicate edges for the same facts. Provenance was
the bare word `develop`, which named the actor but not the source. And
`explainConnection()` traversed every live relation, so a `contradicts` or
`supersedes` edge counted as ordinary connectivity — a contradiction could be
presented as a support path. `searchMemory()` accepted an `ownerId` and ignored
it.

## Decision

1. **Stable identity.** An edge is identified by what it says, not by when it was
   built: `stableEdgeId(owner, from, to, relation)` = `edg_` + the first 16 hex of
   sha256 over a **JSON-encoded** tuple `[owner, from.type, from.id, to.type,
   to.id, relation]`. JSON, not a `|`-joined string, because node ids are only
   `minLength: 1` and may contain the separator; the reviewer's collision tuple
   (`"b|idea:c"` vs `"b"` + `"c|claim:d"`) is a unit test. `developEdges()` uses
   the id, and the store's `ON CONFLICT(id) DO UPDATE` upsert keeps one row per
   fact. Provenance names the source: `develop:<fragment id>` for the
   `derived_from` edge, `develop:<claim id>` / `develop:<gate id>` for the
   `references` edges. A re-upsert keeps the first `created_at` (column and JSON
   payload); `putEdge` refuses an id that already names a different edge
   (`EDGE_ID_CONFLICT`) instead of rewriting that row, so a caller-supplied id
   cannot take over another fact.
2. **Connectivity is not semantics.** `CONNECTIVITY_RELATIONS` (`derived_from`,
   `references`, `supports`, `outcome_of`) may carry a path;
   `SEMANTIC_RELATIONS` (`contradicts`, `supersedes`, `duplicates`,
   `collided_with`) record a relationship about the nodes and never make one node
   a support path to another. `explainConnection()` traverses connectivity only;
   semantic edges stay visible through `listEdges()` and `exportMemory()`.
3. **Owner scope for search, in SQL.** `searchMemory(query, { ownerId })` returns
   only nodes touched by that owner's live edges, and the predicate runs in the
   query (`EXISTS (SELECT 1 FROM edges …)`), not as a post-filter over rows read
   from every owner; with no `ownerId`, local mode keeps its unscoped search. The
   store's contract is that a hosted store scopes every query by owner
   (`data/schemas/edge.schema.json`), and a post-filter would break that contract
   even when the result set happens to be right. Limitation recorded: fragments
   and ideas carry no owner column yet, so the graph is the scope — adding owner
   columns is a future schema slice, not this one.

## Alternatives

- **A DB unique index on the natural key.** Rejected: it needs a store migration
  and collides with soft-delete/re-add, where the same fact may legitimately come
  back after a delete.
- **Random ids with CLI-only dedupe.** Rejected: the API and server would keep
  writing duplicates; the fix belongs where edges are minted.
- **Owner columns on fragments/ideas now.** Rejected as out of scope: it is a
  schema change with a migration, larger than this card.

## Migration

None. Ids are opaque and the schema is untouched (`^edg_[a-z0-9]{8,}$` still
matches), so stored random-id edges stay valid; the relation split is a read rule;
the provenance form is additive text. No data rewrite.

### Tier

It is not a frozen path (ledger, verifier, gate engine, promotion rule), so owner
approval beyond the ADR review is not required.

## Consequences

- Two genuinely distinct edges with the same owner, endpoints and relation now
  collapse by design — that is the deduplication — and an id that names a
  different fact is rejected rather than upserted over another row.
- Consumers reading provenance must accept `develop:<id>`; the bare `develop`
  string is gone.
- Connection explanations no longer cross semantic edges; a contradiction is
  surfaced as an edge, not as a path, which is the point.
