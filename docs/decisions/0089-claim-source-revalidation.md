# 0089 — Re-check a claim against a re-fetched source snapshot

- Status: accepted
- Date: 2026-12-08
- Issue: #26
- Risk: T2 (ledger/verifier-adjacent; no frozen path)

## Context

A `verified` claim is bound to the `snapshot_hash` of every source it cites
(`#174`). Until now nothing compared a re-fetched source with that snapshot.
A source can change after a claim was verified, and the claim would keep
`verified` while its evidence no longer says the same thing.

The verifier contract (`#22`) decides whether the current span supports the
claim. The missing piece is the comparison and demotion path, not a second
verifier and not a background fetcher.

## Decision

`Application.recheckClaimSources(ideaId, claimId, sources)` takes the source set
the caller re-fetched and:

1. snapshots the stored claim (`snapshotClaim`) and the supplied set;
2. compares them with `detectSourceChanges` (span, snapshot hash, removed and
   added URLs);
3. returns without a write when the version is unchanged;
4. otherwise re-verifies with the existing `reverifyClaim` contract and writes
   the resulting claim;
5. appends exactly one audit event:
   - `claim.demoted` when the status changed (a `verified` claim no longer
     supported),
   - `claim.reverified` when the status is unchanged but a source changed.

The event carries `claim_id`, `old_hash`, `new_hash`, `previous_status`,
`status`, the changed URLs, and the complete `previous`/`current` snapshots
(kind, URL, span hash, snapshot hash, status). The old version is therefore
readable from the append-only event log after the `claims` row is overwritten.

## Options considered

- **A second verifier for re-fetch.** Rejected: the merged verifier contract is
  the one that decides support; a re-fetch path with a different judge would
  make `verified` mean two things.
- **A background re-fetch scheduler.** Rejected by the card: it owns comparison
  and demotion, not scheduling, timeouts or network policy.
- **Adding a `claim_versions` table.** Rejected: the card forbids a schema
  change, and the event log already gives an append-only record. A table can be
  added later without changing this method's contract.
- **Writing `stale` as a new status.** Rejected: the schema does not declare it;
  the demotion uses the verifier's existing status (`unsupported`).

## Consequences

- A changed span or snapshot re-judges the claim; a supporting refetch keeps
  `verified` and records `claim.reverified`.
- An unchanged set performs no write and no verification, so a polling caller
  cannot turn revalidation into a write-amplification loop.
- The verifier await stays outside `store.transaction`; the transaction covers
  only the claim write and the event.
- The write is a compare-and-retry (`#546`): the row is compared inside the
  transaction with the one the verifier judged, and a claim another writer moved
  is re-judged, carrying any source attached in that window instead of
  overwriting it. A claim that keeps moving is refused with `CLAIM_BUSY` after
  three retries, like the other two claim writers.
- The caller is responsible for fetching the source and computing its new
  `snapshot_hash`; this method never reaches the network.
- A verified claim with a source that no longer has a `snapshot_hash` is refused
  by `snapshotClaim` before any write (`SNAPSHOT_REQUIRED`).

## Revisit trigger

A route or CLI verb that re-fetches sources needs a timeout and a provenance
record; that is a separate card. If readers need to query old claim versions
without scanning events, add `claim_versions` in a schema migration.
