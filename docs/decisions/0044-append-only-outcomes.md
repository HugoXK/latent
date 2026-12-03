# 0044 — Outcomes are append-only, and every idea version stays readable

- Status: proposed (T2; a PASS at the tip is the gate)
- Date: 2026-12-03
- Owner: HugoXK
- Issue: #160
- Decision owner: HugoXK (repository owner)

## Context

The store recorded two things by overwriting them:

- `putIdea` was `INSERT ... ON CONFLICT(id) DO UPDATE`: writing v2 of an idea
  replaced the v1 row, so the history the ledger and the gate audit point at was
  gone after the first revision.
- There was no `outcomes` table at all. `packages/core/src/priors.ts` consumes
  outcomes (`observationsFromOutcomes`) but had no persistence path to read them
  from; the file says so itself ("lands with the outcome primitive").

The architecture contract already requires the behaviour
([architecture.md](../architecture.md): "every version is immutable", "A new
version of an idea never mutates an old version", and "The event log is
append-only; a correction is a new event, never an update"). The store did not
implement it.

## Decision

1. **Outcomes are rows that never change.** `outcomes(id TEXT PRIMARY KEY,
   idea_id, decided_at, data)`. A second write with the same `id` is refused with
   `STORE_OUTCOME_DUPLICATE`; a correction is a new row whose `supersedes` names
   the row it corrects. `readOutcomes(idea_id)` returns them ordered by
   `decided_at`, then `id`, and both the corrected and the correcting row stay
   readable. There is no update or delete path in the API.
2. **Idea history is `idea_versions(idea_id, version, data)`, keyed by
   `(idea_id, version)`.** `putIdea` writes the head row and the version row in
   one transaction. `getIdeaVersion(id, n)` reads any version; `listIdeaVersions`
   reads all of them.
3. **The head is not history yet.** A version behind the head cannot be
   rewritten: `STORE_IDEA_VERSION_IMMUTABLE`. Rewriting the *head* at its own
   version number is the one exception, because the brief compiler attaches
   `brief_ref` to the version it just transitioned to; refusing it would force a
   version bump to record one field, and the version row is replaced in place,
   never appended twice. Writing the same bytes back is a no-op.
4. **The version row is written before the head row**, and both inside
   `Store.#atomic`, which joins an open `transaction()` instead of nesting. A
   caller that already wrapped several writes (`application.develop`) keeps one
   transaction and one commit.
5. **Migration 7 → 8** adds both tables. The backfill gives every pre-existing
   `ideas` row exactly one `idea_versions` row — the head version it still had —
   through `INSERT OR IGNORE`, so opening the same file twice does not duplicate
   it. The backfill is code, not SQL inside the migration, because a v1 file from
   before the memory migration has only `fragments`: a raw `SELECT ... FROM ideas`
   would abort the migration on a table that does not exist yet.
6. **`data/schemas/outcome.schema.json` is the shape**, registered as
   `assertValid("outcome", ...)` at the store boundary like every other
   primitive. `decision` is `approved` / `tested` / `shipped` / `abandoned`, the
   four words [architecture.md](../architecture.md) uses for the
   `briefed → learned` transition.

## Alternatives considered

- **Keep `putIdea` as an upsert and snapshot history in the event log only.**
  Rejected: the event payload is an audit record, not a queryable version, and
  `getIdeaVersion` cannot be answered from it without replaying every event.
- **Bump the idea version when `brief_ref` is attached.** Rejected for this card:
  it changes what `brief.idea_version` means relative to the head, and that
  decision belongs with the brief compiler, not with the storage invariant.
- **Soft-delete on correction instead of `supersedes`.** Rejected: the priors
  module has to know which row won, and a flag that can be flipped is exactly the
  mutability this card removes.

## Consequences

- Every write path that used `putIdea` as an upsert now creates a version. A
  caller that updates an idea's status without bumping `version` rewrites the
  head, which is allowed; a caller that tries to rewrite a superseded version now
  fails loudly instead of silently losing history.
- `outcomes` has no retention or purge path yet (`#283` owns policy).
- The event audit fields (`actor`, `payload_hash`) are **not** part of this card;
  they stay in the event log discussion.
- `SCHEMA_VERSION` is exported from the store so a test that means "the shipped
  version" does not hard-code a number that every migration changes.
