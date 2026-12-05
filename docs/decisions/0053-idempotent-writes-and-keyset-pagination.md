# 0053 — A retried write replays a stored response, and a list pages by keyset

- Status: proposed (T2; a PASS at the tip is the gate)
- Date: 2026-12-05
- Decision owner: Latent Dev 2 (implementation); merge gate is the review PASS
- Context issue: #170 (W2-07)

## Context

The published contract promised two things the server did not have.
`docs/api.md` listed `Idempotency-Key` as "accepted and ignored", so a client that
retried a `POST /v1/fragments` after a timeout captured the fragment twice — the
failure mode is not hypothetical, it is what a retry means when the server has no
memory of the first attempt. And both list routes returned `next_cursor: null`
unconditionally while accepting a `limit` of at most 200, so a corpus larger than
one page could be read only by guessing offsets that the API did not offer.

`/readyz` answered `200` with eight `COUNT`s on every call, including while the
store was unreadable: the endpoint whose whole job is to say whether the process
can serve answered "yes" from a dead database.

## Decision

1. **The idempotency key is a row, and the row holds the response.** A new
   `idempotency_keys(key TEXT PRIMARY KEY, fingerprint TEXT NOT NULL, status
   INTEGER NOT NULL, body TEXT NOT NULL, created_at TEXT NOT NULL)` table is
   migration 9 → 10. The fingerprint is `sha256(method + " " + route + "\n" +
   JSON.stringify(body))`. The *first* request with a key runs the write and
   stores its `2xx` status and exact response body; a retry with the same
   fingerprint replays those bytes and writes nothing; the same key with another
   fingerprint is `409 IDEMPOTENCY_CONFLICT` and writes nothing. A refused
   (`4xx`) request does not record the key, so the corrected request is a fresh
   attempt rather than a conflict with the mistake. The insert is
   `ON CONFLICT DO NOTHING` inside one transaction, so two racing requests cannot
   both claim to have stored the first response.
2. **A list pages by keyset, not by offset.** A cursor is the base64url of
   `created_at,id`; the query returns rows strictly after that pair in
   `(created_at, id) DESC` order. A page boundary is therefore a position in a
   total order, and a row inserted between two requests cannot shift a later page
   into repeating or skipping a row — which an offset cannot promise.
3. **The public surface is limited per address, in memory.** 60 requests per
   minute per client address across `/healthz`, `/readyz`, `/`, `/index.html`,
   `/ui*` and `/assets/*`, answered as `429 RATE_LIMITED` with `Retry-After`.
   `/v1/*` is excluded on purpose: its limits belong with the principal model in
   `#164`, and a second counter there would be a guess at that card's policy.
4. **Readiness is cached for one second and fails closed.** A store that throws
   is `503 NOT_READY`; a cached count is at most one second old, which is the
   window a caller that saw an uncomfortable reading already tolerates.

## Alternatives

- **A client-supplied resource id with a unique constraint.** Changes resource
  identity and forces every client to invent one; `Idempotency-Key` is the
  contract already published.
- **Store the key and re-run the handler on replay.** A replayed `POST
  /v1/ideas` would develop a second idea with new ids — the opposite of a replay.
- **Offset pagination.** Two inserts between pages shift every later page by two
  rows and silently drop rows; keyset has no such failure.
- **A per-route rate budget, or a shared/distributed limiter.** Per route lets a
  caller spend 60 per route; a distributed counter is out of scope for a
  single-process local install. The in-memory, per-instance scope is stated, not
  implied.

## Consequences

- `idempotency_keys` rows are never deleted; retention belongs with the outbox and
  audit cleanup (`#159`) and is a stated non-goal of `#170`.
- A key is scoped to one route, so the same string on `/v1/fragments` and
  `/v1/ideas` are two keys; a conflict always refers to one route.
- Cursors are opaque by design; a client may not construct one.
- The limiter is process-local: two processes in front of one database see two
  budgets.
- `next_cursor` gaining a value is additive for a reader that treats it as opaque.

## Risk and rollback

The migration only creates a table (`CREATE TABLE IF NOT EXISTS`); the rollback is
`DROP TABLE idempotency_keys` and reverting the routes to ignore the header. No row
is rewritten and an older build opens the database without noticing the table. The
limiter holds no persistent state, so a restart clears it.

## Reconsider when

- A second server process or a shared cache exists, at which point the in-memory
  limiter and the per-process budget must move.
- The `idempotency_keys` table is worth measuring: if it outgrows the outbox, its
  retention stops being a non-goal.
- `#164` defines per-principal limits, at which point `/v1/*` gains a counter and
  this record's exclusion of it is superseded.
