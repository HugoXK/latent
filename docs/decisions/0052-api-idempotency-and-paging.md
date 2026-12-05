# 0052 — A retry is replayed from a stored response, and a page resumes from a row

- Status: accepted (T2; a PASS at the tip is the gate)
- Date: 2026-12-05
- Owner: HugoXK
- Issue: #170 (G2: #169 → #170 → #262, one review)
- Related: #164 (the identity whose budgets `/v1/*` will get), #262 (the OpenAPI
  parity that documents these routes)

## Context

`docs/api.md` printed an `Idempotency-Key` example and said the header was ignored,
and the two list routes returned `next_cursor: null` as a constant
(`apps/server/src/index.ts:249` and `:322` before this change). Two consequences,
both reproducible:

- A caller that retried `POST /v1/fragments` after a timeout wrote a second
  fragment. The CLI retries; a network failure is the normal case, not the edge.
- `?limit=` was honoured, but there was no way to ask for "the next fifty". A
  caller that wanted everything had to page by guessing offsets against a store
  whose order is a timestamp.

The store could not answer either question: nothing recorded a request key, and
`listFragments`/`listIdeas` took a limit and returned a prefix.

## Decision

1. **Idempotency is a stored response, not a stored request.** A migration at the
   end of `MIGRATIONS` adds `idempotency_keys(key, fingerprint, status, body,
   created_at)`. `POST /v1/fragments` and `POST /v1/ideas` write the response they
   sent, keyed by the caller's `Idempotency-Key`, with a sha256 over the canonical
   body as the fingerprint. The same key and fingerprint replays the stored
   response with `Idempotency-Replayed: true`; a different fingerprint is `409
   IDEMPOTENCY_CONFLICT`; no header keeps the old behaviour. The first writer wins
   (`INSERT … ON CONFLICT DO NOTHING`, then read back), so a retry that arrives
   while the original is still running replays it rather than overwriting it.
2. **A cursor is a row, not an offset.** `next_cursor` is base64url of the last
   row's sort position and id; the store filters on
   `(position, id) < (cursor.position, cursor.id)` and orders by the same pair.
   Fragments use `captured_at DESC, id DESC`; ideas use the key the list has
   always displayed, `updated_at` then `created_at`, so page two continues the
   list a reader was looking at instead of re-sorting it by a column nobody sees.
   Both routes ask for `limit + 1` rows to learn whether a next page exists
   without a second query. An undecodable cursor is `400 INVALID_QUERY` naming
   `cursor`; it never silently returns the first page.
3. **The migration is appended, never inserted.** A database that already ran the
   outbox must still migrate; the `#160` lesson (`MIGRATIONS` is positional)
   applies unchanged.
4. **`/readyz` reports the store, and caches for one second.** Eight `COUNT`s per
   probe became one per second, and a store that throws is `503 NOT_READY` with
   the store's own message instead of `200`.
5. **The unauthenticated routes are throttled; `/v1/*` is not.** Sixty requests a
   minute per address on `/healthz`, `/readyz`, `/`, `/ui*`, `/assets/*`, then
   `429 RATE_LIMITED` with `Retry-After`. `/v1/*` budgets belong to the principal
   in `#164`; a second, weaker policy here would be one to remove later.

## Alternatives

- **Idempotency by unique constraint on content.** Rejected: two deliberate
  identical captures are legitimate, and a content hash would make the second one
  a conflict the caller never asked for.
- **Offset pagination (`?offset=`).** Rejected: a delete between pages shifts the
  next page by one and repeats a row; the defect is exactly the one this card
  exists to fix.
- **Sliding-window rate limit.** Rejected for now: the contract is "sixty a
  minute", a fixed window states it exactly, and a sliding log costs memory a
  loop should not be able to spend. Reconsider if bursts at a window boundary
  become a real complaint.
- **Throttling `/v1/*` here.** Rejected: `#164` gives the caller an identity, and
  a per-IP rule in front of it would have to be deleted then.

## Consequences

- A retried write is safe; the caller sees the first response, not a second row.
- A list is resumable without repeating or skipping, including while rows are
  deleted between pages.
- `idempotency_keys` grows without bound today. The card does not set a retention
  window; a follow-up should, and the table carries `created_at` so it can.
- The idea cursor is named after `created_at` on the wire (the card's wording) but
  carries `updated_at` when the row has one. The name is the card's; the behaviour
  is the list's existing order, and `docs/api.md` says so.
- A store implementation that predates cursors still works: the application sorts
  and slices the rows it gets, so a port cannot leak a whole table by ignoring a
  parameter.
