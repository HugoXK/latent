# 0054 — A retry is replayed from a stored response, and a page resumes from a row

- Status: accepted (T2; a PASS at the tip is the gate)
- Date: 2026-12-05
- Owner: HugoXK
- Issue: #170 (G2: #169 → #170 → #262, one review)
- Related: #164 (the identity whose budgets `/v1/*` will get), #262 (the OpenAPI
  parity that documents these routes)

## Context

`docs/api.md` printed an `Idempotency-Key` example and said the header was ignored,
and the two list routes returned `next_cursor: null` as a constant
(`apps/server/src/index.ts`, `:249` and `:322` before this change). Two consequences,
both reproducible:

- A caller that retried `POST /v1/fragments` after a timeout wrote a second
  fragment. The CLI retries; a network failure is the normal case, not the edge.
- `?limit=` was honoured, but there was no way to ask for "the next fifty"; a
  caller paged by guessing offsets against a store ordered by a timestamp.

The store could not answer either: nothing recorded a request key, and
`listFragments`/`listIdeas` took a limit and returned a prefix.

## Decision

1. **Idempotency is a stored response, not a stored request.** A migration at the
   end of `MIGRATIONS` adds `idempotency_keys(key, fingerprint, status, body,
   created_at)`. `POST /v1/fragments` and `POST /v1/ideas` write the response they
   sent, keyed by the caller's `Idempotency-Key` scoped to its route (the server
   stores `${route}:${key}`, so one string on two routes is two records and the
   schema keeps its single `key` column), with a sha256 over the canonical body as
   the fingerprint. The same key and fingerprint replays it with
   `Idempotency-Replayed: true`; a different fingerprint is `409
   IDEMPOTENCY_CONFLICT`; no header keeps the old behaviour.

   The key is **reserved before the work**, with `status: 0` and an empty body:
   the first request owns the row, a concurrent one polls it until the owner fills
   in the answer and then replays that answer, and work that throws deletes the
   reservation so the next retry can own the key. Both write routes release in
   their catch: `apps/server/src/index.ts:1150` (`releaseIdempotency`, fragments)
   and `apps/server/src/index.ts:1230` (`releaseIdempotency`, ideas).
   A `capture` that throws is covered too — the first version released only on
   `develop`, and a retry of the failed write waited out the TTL for a `409`.
   Reserving after the work — the first version of this change — let two
   concurrent retries both read `null`, both run `develop`, and the loser's idea
   survive beside the single stored row; the review on `#418` reproduced exactly
   that. A key replays for 24 hours, then the row is dropped when next presented.
2. **A cursor is a row, not an offset.** `next_cursor` is base64url of the last
   row's sort position and id; the store filters on
   `(position, id) < (cursor.position, cursor.id)` and orders by the same pair.
   Fragments use `captured_at DESC, id DESC`; ideas use the key the list has
   always displayed, `updated_at` then `created_at`. Both routes ask for
   `limit + 1` rows to learn whether a next page exists. An undecodable cursor is
   `400 INVALID_QUERY` naming `cursor`, never page one.
3. **The migration is appended, never inserted.** A database that already ran the
   outbox must still migrate; `MIGRATIONS` is positional (`#160`).
4. **`/readyz` reports the store, and caches for one second.** Eight `COUNT`s per
   probe became one per second, and a store that throws is `503 NOT_READY` with
   its own message instead of `200`.
5. **The unauthenticated routes are throttled; `/v1/*` is not.** Sixty requests a
   minute per address on `/healthz`, `/readyz`, `/`, `/ui*`, `/assets/*`, then
   `429 RATE_LIMITED` with `Retry-After`. `/v1/*` budgets belong to the principal
   in `#164`; a weaker policy here would have to be removed later.

**Scope of this stack.** This ADR covers a two-PR stack. Decision 1 and its
migration ship in stack 1/2 (`#421`); decisions 2, 4 and 5 — cursor paging,
`/readyz` caching and the unauthenticated throttle — ship in stack 2/2 (`#422`).
A reader of `#421` must not treat those three as implemented there.

## Alternatives

- **Idempotency by unique constraint on content.** Rejected: identical captures
  are legitimate; a hash would turn the second into an unwanted conflict.
- **Offset pagination (`?offset=`).** Rejected: a delete between pages shifts the
  next page by one and repeats a row — the defect this card exists to fix.
- **Sliding-window rate limit.** Rejected: "sixty a minute" is stated exactly by a
  fixed window, and a sliding log costs memory a loop should not be able to spend.
- **Throttling `/v1/*` here.** Rejected: `#164` gives the caller an identity.

## Consequences

- A retried write is safe; the caller sees the first response, not a second row.
- A list is resumable without repeating or skipping, including while rows are
  deleted between pages.
- `idempotency_keys` has a 24-hour read window, swept lazily: a key past the window
  is deleted when it is next presented, so a key never presented again stays on
  disk until a background sweep exists. The card set no window; this one is ours
  and is written down here rather than left implicit.
- The idea cursor is named after `created_at` but carries `updated_at`; `docs/api.md`
  says so.
- A store that predates cursors still works: the application sorts and slices the
  rows it gets, so a port cannot leak a whole table by ignoring a parameter.
- The in-process race is closed by the synchronous `getIdempotency` → `reserve`
  pair with no `await` between them (`apps/server/src/index.ts`, `:184-186`), not by
  `ON CONFLICT DO NOTHING`: two server processes on one SQLite file would both
  take that branch and run the work. One process per database file is the
  assumption today; a multi-process deployment needs a real lock or an owner
  column.
- A process killed between reserve and complete (a crash, not a throw) leaves
  `status: 0` until the 24-hour window: a fresh key recovers, the same key does
  not. The throw path releases; a crash path would need a takeover rule.
- The stored response is a second copy of the fragment text, and
  `idempotency_keys` is not covered by `docs/security.md`'s "deleting a fragment
  deletes it and its derived rows". A replay after `latent delete` therefore
  returns the stored `201` with an id whose `GET /v1/fragments/:id` then answers
  `404`. That is the answer the caller already received, aged out by the same
  24-hour window; it is named here rather than left implicit.
- Rollback: drop `idempotency_keys` and the route hooks; the table is additive.
