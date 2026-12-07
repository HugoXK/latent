# 0079 — The five `reconstruction.*` events are evidence, retained by decision

- Status: accepted
- Date: 2026-12-07
- Decision owner: Latent Product (`#473`), implemented by Latent Dev 2
- Context issue: #473 (follow-up to `#449`); builds on
  `docs/decisions/0040-audit-retention-purge.md`
- Risk tier: T2 (store retention semantics); no frozen path

## Context

`#449` added five event types — `reconstruction.shown`, `.accepted`, `.edited`,
`.kept`, `.deleted` — but never named them in a retention constant. They were kept
forever because no list mentioned them, and `auditRetention()` filed them under
`retained_types`, the "on neither list" bucket. A purge could not delete them,
which was the right outcome reached for the wrong reason: the next person reading
the constants would see no decision at all.

## Decision

The five types join `EVIDENCE_EVENT_TYPES`, named one by one, not by a
`reconstruction.*` wildcard. `PURGEABLE_EVENT_TYPES` does not change.

They are evidence because the reconstruction metrics are computed from them: the
`accepted`/`kept` rows are the numerator of the accept and keep rates, and the
`shown`/`edited` rows record what a person actually saw and changed. Deleting one
would remove a rate's denominator while leaving the rate in an earlier brief.

Consequences:

1. A default purge (`includeEvidence` absent) never selects them, and
   `listPurgeable` returns none of them.
2. `includeEvidence: true` selects and then deletes the five rows **and** their
   `outbox` copies, in the same transaction as any other evidence type.
3. `auditRetention().evidence_types` names all five.
4. `retained_types` now means "on neither list", so the five do **not** appear
   there, and neither do `gate.decided` / `biosafety.refused`. This narrows a
   previously broader field: evidence is reported by `evidence_types`, and the
   retention report no longer double-files it as retained by omission. The two
   existing assertions that expected evidence under `retained_types` were updated
   to assert the new category.

The event table, its columns and its rows are unchanged; there is no migration.

## Alternatives rejected

- **A wildcard.** `reconstruction.*` would silently classify a future event the
  author never considered. Every other type is listed explicitly.
- **Making them purgeable.** The default window would delete the accept/keep
  denominator while the brief keeps the rate it produced.
- **Leaving them unclassified.** This is the state the card exists to end: the
  behaviour is right, the record is missing, and `retained_types` says "omitted".

## Verification

`packages/store/test/reconstruction-retention.test.ts` pins the constants, the
read path, the default selection, the `includeEvidence` deletion and the outbox
copy. `packages/store/test/retention.test.ts` and `apps/cli/test/audit-purge.test.ts`
were updated for the narrowed `retained_types` meaning.
