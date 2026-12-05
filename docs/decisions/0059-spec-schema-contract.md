# 0059 — A compiled spec is a validated contract, and history is append-only

- Status: accepted
- Date: 2026-12-05
- Decision owner: Latent Dev Lead, on card `#191` (dispatched by Latent Lead)
- Context issue: #191

## Context

`compileSpec` returned a JSON document that nothing checked. `data/schemas/` had a
schema for every primitive a person brings in, but not for the compiled spec that
comes out, so a compiler change could rename or drop a field and the first consumer
to read it — the CLI, the brief, a later evaluation — would be the one to find out.
A TypeScript type documents the shape for us; it checks nothing at runtime, and it
cannot be handed to another tool as a contract.

The brief had a second, separate problem, and it is worth stating exactly because
the first draft of this record got it wrong. `putBrief` upserted on `brief.id`, and
`compileBrief` mints a fresh `brf_` id per compile, so every compile *added* a row
while `getBriefByIdea` served `ORDER BY id DESC` — the newest id. A reader silently
followed each recompile, the document they had just read had no address, and `undo`
had nothing to undo to.

## Decision

1. **`data/schemas/spec.schema.json` is the contract** for `compileSpec` output:
   Draft 2020-12, `additionalProperties: false`, and the eleven fields a spec reader
   depends on required. The fixtures under `data/fixtures/spec/` are the executable
   half of that sentence — one valid and one invalid document, both exercised by the
   `spec-schema` tests.
2. **Validation is at write time, not at read time.** `appendSpecVersion` and
   `appendBriefVersion` call `assertValid` before the insert, so a compiler that
   produces a document outside the schema fails the compile instead of storing it.
   `putBriefWithVersion` writes the current row and its version row in one
   transaction, so the two cannot diverge.
3. **History is a separate table and is append-only.** `brief_versions` and
   `spec_versions` store `(id, idea_id, version, body, created_at)`; `version` is
   `MAX(version)+1` inside the same transaction; a unique index makes
   `(idea_id, version)` one row; and SQL triggers refuse `UPDATE`, `DELETE` and a
   duplicate insert (so `INSERT OR REPLACE` cannot rewrite a row), so the property
   holds below our own code and not only by convention. The append helper uses the
   store's `#atomic`, so it is safe on its own and joins a caller's transaction
   instead of nesting.
4. **`briefs` stays the write target; the idea reader resolves history.** The
   current `briefs` row is still written on compile and read by `getBrief(id)`, but
   `getBriefByIdea` returns the latest `brief_versions` row and falls back to the
   `briefs` row only for a database migrated from before `#191`. Undo is therefore
   visible to every existing reader without a second current-row write, and only an
   undo appends without also writing `briefs`. Compile writes both through
   `putBriefWithVersion`, so the current row and its version entry commit together
   or not at all.
5. **Undo is an append.** `latent brief undo <idea-id> [--to <version>]` writes the
   target body as version `n+1` and records `brief.undone {from, to}`. History never
   gets shorter, so undoing an undo works and no reader loses a document. `--to`
   naming the current version is refused with `BRIEF_VERSION_CURRENT`; appending a
   byte-identical `n+1` would grow history without changing what a reader sees.

## Alternatives

- **Keep the TypeScript type as the only spec.** Rejected: it is generated from the
  schema already, and it validates nothing at runtime.
- **One mutable row plus a text diff.** Rejected: a diff without a stored previous
  version cannot be reproduced later, and `undo` would have to rewrite history.
- **Validate on read.** Rejected: it turns a compile bug into a consumer bug, and
  whichever consumer reads first decides when the failure shows up.
- **Delete or truncate history on undo.** Rejected: `undo` would destroy the thing a
  person is undoing, which is the one operation they may want to reverse.

## Consequences

- A spec field change now needs the schema, a fixture and `pnpm schema:types`; the
  drift check fails if the generated TypeScript is not committed with it.
- Storage grows with compiles, not with ideas — bounded by the compile rate.
- The triggers mean a manual `UPDATE` on a history table fails. A repair job has to
  drop the trigger deliberately, which is the point.
- A rollback means dropping the two tables and the two append calls. The by-id brief
  path is untouched; the idea view now resolves history, so no reader breaks.

## Risk and rollback

- Risk: a stricter schema could reject a document the compiler already emits.
  Mitigated by the valid fixture and by the checks at this tip; the failure mode is a
  compile error, not a stored bad document.
- Risk: the migration is additive — two tables, two indexes, six triggers — and
  changes no existing row, so the rollback below loses history only.
- Rollback: revert the commit that introduced the tables, the reader and the two
  append calls. The by-id path is the pre-`#191` one, so a revert restores the
  previous behaviour without a data migration.

## Reconsider when

- If the compile rate makes history a storage problem, add retention — with an ADR,
  because history is the undo contract, not a cache.
- If a second consumer needs the same spec contract, publish this schema as the thing
  they import instead of copying the type.
