# 0061 — Owner scoping is a row-level column, and the store never guesses the owner

- Status: proposed (T3; a PASS at the tip and Owner approval are the gate)
- Date: 2026-12-06
- Decision owner: Latent Dev 2 (implementation); merge gate is the review PASS plus Owner approval
- Context issue: #165 (group G1: #165, #166, #167, #168)

## Context

`owner_id` existed on one table, `edges`, and on that table alone it was already
optional at the query layer: `listEdges` applied the owner clause only when the
caller passed one, and `searchMemory` answered for every owner when it was not
given an owner at all — it had no owner parameter, and scoped through edges as a
workaround (#198) because `fragments` and `ideas` carried no owner column.

Everything else was addressed by id alone: `getFragment`, `getIdea`, `getGate`,
`getBrief`, `getBriefByIdea`, `getConstraintState`, `getEdge`,
`deleteFragment`, and every list and search. A second process holding the same
SQLite file — a CLI run while the server is up, a copied database, a backup —
could read and delete another owner's ideas knowing only an id. The single
`local` principal of today's install is why that has not mattered yet; it is not
a property that survives `#164`.

`#165`'s plan was written on the assumption that `#164` (a `Principal` with
hashed tokens and a scope grammar) lands first. `#164` is still `state:ready`
behind `#151` (`state:hold`). The Owner decided on 2026-12-06 that G1 starts now
rather than after `#151`, which is the decision this record is written under: it
documents the seam G1 consumes, not a claim that identity transport exists.

## Decision

1. Tenant content is a row-level column. `fragments`, `ideas`, `claims`, `gates`,
   `briefs`, `constraint_states`, `events`, `snapshots` and `outcomes` get
   `owner_id TEXT NOT NULL DEFAULT 'local'` plus an index. Existing rows backfill
   to `'local'` because that is the only principal a pre-`#164` install had;
   anything else would attribute a row to a tenant that never existed. `outcomes`
   is in the tenant set even though it is a prior, not a primary: its `notes` are
   free text and `listOutcomes()` answered with every owner's rows
2. The owner is an argument, never a defaulted field of the store handle. A
   read, list, search or delete that does not receive one throws
   `OWNER_REQUIRED`; a row owned by someone else answers `null`/empty, not an
   internal error and not a different owner's row. A write naming a different
   owner for an existing id throws `OWNER_MISMATCH` instead of taking the row
   over.
3. `snapshots` keeps content addressing. The sha256 is the primary key and the
   row is public source text, so a per-owner copy would break the dedupe `#174`
   depends on and buy nothing: the content is not the owner's secret. The column
   is added for completeness; `getSnapshot` still answers by hash. This is the
   one documented exception.
4. `Principal` (`packages/core/src/principal.ts`) is the consumed contract:
   `{id, kind, ownerId}`. `kind` is not read from request input — a caller that
   could label itself `human` would make the human-only rules in `#166` and
   `#167` decorative. Today one resolver (`resolvePrincipal`) reads the
   deployment's environment; `#164` replaces it with an authenticated lookup and
   nothing downstream changes.

## Alternatives

- **Bind the owner to the `Store` handle** (`new Store(path, {ownerId})`). It
  cannot be forgotten, and it was rejected: one handle answers one tenant, and
  `#164` needs a server to answer several callers from one process. A handle with
  a fixed tenant would have to be replaced, not extended.
- **Default the owner parameter to `'local'`.** Rejected: it makes the missing
  argument invisible, which is the whole defect — every existing call site would
  keep compiling and keep reading across tenants.
- **Keep deriving the owner from `edges`** (the `#198` workaround). Rejected:
  a node with no edge has no owner, so a freshly captured fragment is readable by
  everyone, and the derivation cannot express "this row belongs to nobody".
- **Make every table's owner part of the five-primitive schema.** Rejected:
  `owner_id` is a storage concern, not part of what a fragment or an idea means;
  `data/schemas/*` is unchanged.

## Consequences

- Every store call that reads or writes tenant content gains an argument. The
  compiler finds them; a mock or an untyped call site would not, which is why the
  migration and the enforcement land as separate commits.
- The event log is scoped too: an audit row belongs to the owner whose action it
  records. Cross-owner audit is a later, deliberate feature if it is ever wanted.
- `searchMemory` scopes on the row's own `owner_id` instead of walking edges, so
  it answers for content whose edges were never written.
- The three version-history tables (`idea_versions`, `brief_versions`,
  `spec_versions`) gain no column of their own: they are reachable only through
  their parent, and every read joins the parent on `owner_id`. A history row
  whose parent is outside the caller's scope is invisible, not orphaned and
  readable.
- A backup of the database still contains every owner's rows. Encryption
  (`#168`) is the half that answers the copied-file case; scoping answers the
  "same file, another principal" case.

## Risk and rollback

The risk is a migration that half-applies: nine `ALTER TABLE`s and nine indexes
run in one transaction, and the store's existing backup-and-restore path
(`#206`) puts the pre-open bytes back if any statement throws. Rollback is
reverting the commit: the added columns are ignored by the previous build, so a
revert needs no data migration of its own.

## Reconsider when

`#164` lands and a request can carry a principal of its own: then the resolver
changes and this ADR's item 4 is the contract to check it against. Reconsider the
`snapshots` exception if a snapshot ever stops being public source text.
