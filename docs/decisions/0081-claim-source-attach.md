# 0081 — A claim climbs to `verified` only through an attached source span

- **Status:** Proposed
- **Date:** 2026-12-07
- **Issue:** [#516](https://github.com/HugoXK/latent/issues/516)
- **Risk:** T3
- **Decision owner:** Latent Product, implemented by the agent on `feat/claim-source-attach`
- **Frozen path:** the promotion rule (`judge`/`applyPromotion` in
  `packages/core/src/claim-sources.ts` write `verified`/`contradicted`), which
  `docs/code-standards.md` puts at T3: green CI + a PASS + owner approval. It does
  not edit `packages/core/src/verifier.ts` or the gate engine; `verified` keeps its
  meaning (AGENTS.md rule 2) and this ADR records the owner approval once granted.

## Context

`verified` was unreachable in production. `develop()` writes every claim with
`sources: []` (`packages/core/src/develop.ts:93`), the reconstruct schema forbids
the model from returning a source, and no CLI command or `/v1` route attached one.
`DeterministicClaimVerifier` is deliberately demote-only: a claim that is not
already `verified` is returned untouched (`packages/core/src/verifier.ts:338-347`).
So `compileBrief` ran its citation check over an empty source set and could only
block `unsupported`/`contradicted`, neither of which any path produced.

The fix is not a new verifier. It is the missing write path: a person who read a
paper can attach the exact span, and the existing verifier decides whether it
supports the claim.

## Decisions

1. **One attach command, one judge.** `attachClaimSource(claim, input)` appends
   the `Source` and then calls the claim's verifier with a probe whose status is
   `verified`, because the verifier contract is demote-only. A supporting span
   promotes; a veto (polarity, chassis, numeric or unit mismatch) demotes to
   `contradicted`; a neutral span leaves the claim where it was. "The span did
   not help" is never evidence against the claim.

2. **A snapshot hash binds the promotion.** `verified` is only written when every
   source carries a `snapshot_hash`. The hash comes from an explicit
   `snapshot_hash`, the full `content` the caller fetched, or the supporting span
   itself; the response's `snapshot_basis` says which. Hashing the span is
   honest about what was checked, not a claim that the whole page is immutable.
   This gives #26 a hash to compare when a source changes.

3. **Grade C cannot be verified.** `claim.schema.json` `allOf/1` forbids
   `confidence_basis: "C"` with `status: "verified"`. The judge checks it before
   writing and returns `C_CANNOT_BE_VERIFIED` with the claim unchanged, instead of
   letting the store reject a row as a 400/500.

4. **Demotion is symmetric, and #26 reuses it.** `verifyClaimSources` runs the
   same judge over the sources already held. A claim that was `verified` and no
   longer has support becomes `unsupported`; a veto makes it `contradicted`. A
   re-verification that changes nothing writes no event.

5. **Audit carries hashes, never text.** An attach writes one
   `claim.source_added` event and, when the status changed, exactly one
   `claim.{verified,contradicted,unsupported}`. Both payloads carry
   `source_url_hash`, `span_hash` and `snapshot_hash`, so an operator can audit
   provenance without the ledger event becoming a copy of private text.

6. **The route is scoped.** `POST /v1/ideas/{id}/claims/{claimId}/sources` and
   `.../verify` require `claims:write`; `claims` joins the principal resources.
   The CLI and the API call the same application methods, so there is one
   enforcement point.

## Consequences

- `verified` is reachable from the CLI and the API, and the only way to reach it
  is a span the verifier judged.
- A caller who only has a URL cannot promote a claim: no span, no support.
- `snapshot_hash` derived from the span is weaker than a full-page hash; a page
  that changes outside the span is not detected. #26's full-content binding
  (`content` / explicit hash) remains the stronger option.
- The claim schema is unchanged. No migration; existing rows stay readable.

## Alternatives

- **Let the model return sources in `reconstruct-output`.** Rejected: the model
  would be authoring its own evidence. AGENTS.md rule 2 makes the source a human
  input.
- **Promote whenever a URL exists.** Rejected: a URL is not a span, and the
  verifier already refuses a URL without a span.
- **Auto-promote on attach regardless of basis.** Rejected: grade C is an
  explicit "re-characterise first" and the schema already encodes it.
