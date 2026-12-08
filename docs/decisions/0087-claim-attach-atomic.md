# 0087 — Claim-source attach is a compare-and-retry, not a lock

- **Status:** accepted · **Date:** 2026-12-08 · **Issue:** #546 (from #517)

## Decision

`attachClaimSource` re-reads the claim inside the write transaction and judges
again if the row moved while the verifier ran. Three retries, then `CLAIM_BUSY`.
The verifier still runs outside the transaction.

## Context

`attachSourceToClaim` was awaited between the read and the write — deliberately,
since holding a SQLite write across it blocks every writer. Two attaches
overlapping there judged one snapshot and the second `putClaims` dropped the
first source, a veto included, leaving the claim `verified`.

## Options

1. Write across the verifier — serialises every attach behind a model call.
2. A per-claim in-process mutex — one process only; the store is the boundary.
3. Compare-and-retry in the transaction (chosen) — the await stays outside it.

## Consequences

A conflict costs one re-judge; a regression that makes all attaches conflict
shows as `CLAIM_BUSY`, not silent loss. The claim merges both attaches: two
sources, one `claim.source_added` each, one `claim.contradicted`. `rejudgeClaim`
takes the same compare-and-retry loop and is covered by
`packages/core/test/claim-source-concurrency.test.ts`. A per-claim in-process
queue was rejected for the same reason as a mutex: the CLI and the server are
separate processes over one `node:sqlite` file, and only a check inside the write
transaction spans both. If the verifier goes
remote, measure re-judge cost under contention before adding a version column.
