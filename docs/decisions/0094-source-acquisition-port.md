# 0094 — One source-acquisition port, with an offline fixture and an opt-in live adapter

- Status: proposed
- Date: 2026-12-08
- Decision owner: Latent Product
- Context issue: #573
- Risk tier: T2

## Context

The ledger's central promise is that `verified` means a source span supports the
claim. Today the verifier can judge a span a person pasted, and retrieval can
search rows already in the local store, but nothing in `apps/*` can fetch a
source, snapshot it, record its licence and enforce a temporal cutoff. Evidence
therefore depends on the user already holding the evidence, which is the failure
mode the ledger exists to remove.

Two temptations are wrong:

1. **Bake one vendor into the core.** A Crossref call inside `packages/core`
   would put a network dependency in the frozen layer and make the ledger
   untestable offline.
2. **Treat a search hit as a source.** A title and a URL are not evidence. A
   claim may only be promoted by a span drawn from fetched bytes.

`packages/core/src/ports.ts` already isolates `Reconstructor`, `ModelProvider`,
`AgentRuntime`, `SearchProvider` and `Calibrator`. Acquisition belongs beside
them: the core decides *whether* bytes may become evidence, an adapter decides
*how* to fetch them.

## Decision

1. **One port.** Add `SourceAdapter` to `packages/core/src/ports.ts`:

   ```ts
   interface SourceAdapter {
     readonly id: string;
     search(query, options?: SourceSearchOptions): Promise<SourceCandidate[]>;
     fetch(candidate, options?: { now?: string }): Promise<FetchedSource>;
   }
   ```

   `SourceSearchOptions` carries an optional `cutoff` and `limit`.
   `SourceCandidate` is a real URL (or `""`), a title, a kind and a publication
   date. `FetchedSource` carries the fetched `content`, the reported `license`,
   `published_at`, `retrieved_at` and `content_hash`.

2. **The adapter fetches; the core refuses.** `acquireSource` in
   `packages/core/src/source-acquisition.ts` is pure: no clock, no network, no
   store write. It calls `search` and `fetch`, then applies four refusals:
   `SOURCE_NOT_FOUND`, `SOURCE_AFTER_CUTOFF`, `SOURCE_HASH_MISMATCH` and
   `SOURCE_ADAPTER_FAILED` (plus `SOURCE_URL_MISSING` when an adapter returns no
   URL). A thrown error is never turned into a source.

3. **Cutoff means publication, not retrieval.** `publishedOnOrBefore` compares
   the source's `published_at` to `cutoff`. A source with no publication date
   cannot be proven to predate a cutoff, so it is refused with
   `SOURCE_AFTER_CUTOFF` rather than accepted by default. `retrieved_at` is
   recorded separately as `accessed_at`.

4. **No fabricated evidence.** The adapter's `content_hash` must equal the hash
   of the bytes it returned. The span is one verbatim sentence from those bytes,
   chosen by the same key-term overlap the verifier uses; if no sentence shares
   enough terms, the span is null and the claim is not promoted. No URL is
   minted when the adapter returned none: an empty URL is `SOURCE_URL_MISSING`,
   not `https://doi.org/<id>`.

5. **Promotion stays in one place.** Acquisition does not re-implement the
   promotion rule. It calls `attachClaimSource`, which already owns the rule: a
   supporting span promotes only when a snapshot binds it; a veto demotes to
   `contradicted`; a grade-C claim stays unchanged. Adding licence and
   publication metadata does not change that rule.

6. **Two adapters ship.** `FixtureSourceAdapter` is deterministic and offline;
   its fixtures live under `data/sources/fixtures/`. `CrossrefSourceAdapter`
   calls the Crossref REST API and is constructed only when a caller names it;
   CI exercises it with an injected `fetch` and a recorded response.

7. **One CLI entry point.** `latent source fetch <idea-id> <claim-id> --query
   <text> [--adapter fixture|crossref] [--cutoff <iso>] [--limit N] [--fixtures
   <dir>] [--json]` searches, fetches, writes the content-addressed snapshot and
   attaches the span through `Application.attachClaimSource`.

8. **Schema.** `claim.schema.json`'s `source` gains optional `published_at` and
   `license`. Both are optional, so no stored claim is invalid and no SQL
   migration is needed: a source lives inside the claim JSON blob. The valid
   fixture carries both fields so the boundary test sees them.

## Alternatives

- **Use `SearchProvider` and treat its hit as the source.** Rejected: it returns
  a title, a URL and a snippet, not fetched bytes and not a licence. It cannot
  distinguish a search result from evidence, and its `fetch` returns a snapshot
  with no temporal bound.
- **One adapter per vendor in the core.** Rejected: a network call in the frozen
  layer, untestable offline, and every new vendor would edit the ledger.
- **Accept an unknown publication date when a cutoff is set.** Rejected: it
  makes `--cutoff` advisory. The safe answer is refusal; the operator can pass
  a source that states its date.
- **Demote a claim to `unsupported` when the fetched span is neutral.** Rejected:
  the existing rule already says a neutral span is not a contradiction. A claim
  that was never verified stays where it was.
- **Store the full page and skip the span.** Rejected: `verified` would then
  depend on a page a human never read, and the verifier would have nothing to
  judge.

## Consequences

- A deployment that wants live acquisition names `crossref`; the default fixture
  adapter makes no network call.
- A source stored by this path carries a snapshot hash, a verbatim span, a
  licence and a publication date, so `latent ledger export` is auditable without
  re-fetching.
- The live adapter fails closed. There is no fallback that manufactures a source
  when the network is down.
- The `jobs`-style capability creep does not apply here: the port adds no HTTP
  route. `latent source fetch` is a local CLI command; the API surface is
  unchanged.
- A future web/PDF adapter implements the same port. It does not touch the
  promotion rule.
- Crossref's abstract is often the only fetchable text; a source without an
  abstract yields an empty content and therefore no span, so it cannot promote
  a claim. That is the honest outcome, not a bug.

## Risk and rollback

The risk is treating fetched text as trustworthy because it arrived through an
adapter. The controls are: the source is untrusted data, nothing executes it,
the snapshot is content-addressed, and the span must pass the same verifier as a
hand-pasted one. The second risk is a cutoff that looks stronger than it is; the
publication-date refusal is what makes it a bound rather than a suggestion.

Rollback is deleting `source-acquisition.ts`, the two adapters, the CLI case and
the two optional schema properties. Existing claims keep their JSON; a claim
whose source has the new fields remains readable because both are optional.

## Reconsider when

Reconsider if a second live adapter shows the port is missing a field (for
example, a licence that varies per section), if Crossref changes the abstract
licence terms, or if acquisition needs to run inside the API rather than the
CLI. A move to an HTTP route needs its own scope and ADR; it is not a silent
extension of this one.
