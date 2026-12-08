# 0085 — Claim-source writes are serialized per claim, and an ambiguous veto is refused

- **Status:** Proposed
- **Date:** 2026-12-08
- **Issue:** [#546](https://github.com/HugoXK/latent/issues/546)
- **Risk:** T2
- **Decision owner:** Latent Dev Lead
- **Frozen path:** no. `judge`'s outcome mapping (`verified` / `contradicted` /
  `unsupported` / `unchanged`) is unchanged; this ADR fixes how a result is
  written and which source a veto names.

## Context

`attachClaimSource` read the claim, awaited the verifier, then wrote a claim
computed from the pre-await snapshot. The await is deliberate — holding a SQLite
write across it would block every other writer — but it leaves a
read-modify-write window. Two attaches started together both read one claim,
each judged only its own source, and the second write dropped the first
source, including its veto and its `claim.source_added` event.

`vetoingSource` also returned `null` when the verifier omitted `span_hash` and
the claim held two or more spanned sources. The attach call site then fell back
to the source being attached, which may be the supporting one, so
`claim.contradictions` could name the wrong source. `verifyClaimSources` passed
`null` instead, leaving a `contradicted` claim with no contradiction row, which
`claim.schema.json` refuses.

## Decisions

1. **Serialize per claim in the application.** `attachClaimSource` and
   `rejudgeClaim` run through a per-claim promise queue. A call reads the claim
   only after the previous call for that claim has settled, so it judges the
   snapshot it will write. Claim ids are unique across ideas, so the id is the
   key. No verifier await moves inside `store.transaction`, and no distributed
   lock is invented: the reported writer is one server process.
2. **An ambiguous veto is refused.** When the promotion is `contradicted` and
   the verifier gives no `span_hash` while the claim holds two or more spanned
   sources, both functions throw `ClaimSourceError("VETO_SOURCE_UNKNOWN")`
   before any store write. The newly attached source is never a fallback. The
   single-span fallback stays: with one spanned source there is nothing to
   guess.
3. **The port states the contract.** `ClaimVerifier` documents that a veto must
   carry `span_hash` when more than one spanned source exists.

## Options considered

- **Compare-and-swap with bounded retries.** Equivalent observable guarantee,
  but it re-runs the verifier on every conflict and needs the claim row to carry
  a version the store does not expose. Rejected for a larger diff.
- **Hold `store.transaction` across the verifier await.** Rejected: it blocks
  every writer in the process, and an arbitrary verifier can be slow.
- **Pick the first spanned source when `span_hash` is absent.** Rejected: that
  is the misattribution this ADR closes.

## Consequences

- Two concurrent attaches keep both sources and the later veto; the event log
  has one `claim.source_added` per attach and one status event per change.
- A custom verifier that vetoes without `span_hash` over multiple spans now
  fails loudly instead of writing an invalid or misattributed contradiction.
  The built-in deterministic verifier always sets `span_hash` on a veto, so the
  default path is unchanged.
- Writes to different claims still run concurrently.

## Revisit trigger

A second writer process, or a store that exposes a row version, makes
compare-and-swap preferable to the in-process queue.
