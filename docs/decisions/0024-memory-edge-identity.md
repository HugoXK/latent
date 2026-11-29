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
   sha256 over `owner|from.type:from.id|to.type:to.id|relation`. `developEdges()`
   uses it, and the store's existing `ON CONFLICT(id) DO UPDATE` upsert keeps one
   row per fact. Provenance now names the source: `develop:<fragment id>` for the
   `derived_from` edge, `develop:<claim id>` / `develop:<gate id>` for the
   `references` edges.
2. **Connectivity is not semantics.** `CONNECTIVITY_RELATIONS` (`derived_from`,
   `references`, `supports`, `outcome_of`) may carry a path;
   `SEMANTIC_RELATIONS` (`contradicts`, `supersedes`, `duplicates`,
   `collided_with`) record a relationship about the nodes and never make one node
   a support path to another. `explainConnection()` traverses connectivity only;
   semantic edges stay visible through `listEdges()` and `exportMemory()`.
3. **Owner scope for search.** `searchMemory(query, { ownerId })` returns only
   nodes touched by that owner's live edges; with no `ownerId`, local mode keeps
   its unscoped search. Limitation recorded: fragments and ideas carry no owner
   column yet, so the graph is the scope — adding owner columns is a future schema
   slice, not this one.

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
  collapse by design — that is the deduplication.
- Consumers reading provenance must accept `develop:<id>`; the bare `develop`
  string is gone.
- Connection explanations no longer cross semantic edges; a contradiction is
  surfaced as an edge, not as a path, which is the point.
