# 0056 — A repeated `Idempotency-Key` header is refused, not joined

- Status: proposed (T1; a PASS at the tip is the gate)
- Date: 2026-12-05
- Decision owner: Latent Dev Lead (implementation); merge gate is the review PASS
- Context issue: #170 (review on `#424`, finding B1)

## Context

`docs/api.md` publishes `Idempotency-Key` as the caller's key: the same key with
the same body replays the first response, and the key is scoped to the route it
was first used on. Nothing said what happens when a request carries the header
twice.

Node joins repeated request headers with `", "` before Fastify sees them, so the
shipped code read `first, second` as one key. That string is not either value the
caller sent: a client (or a proxy) that duplicated the header once, then retried
with a single header, would be treated as a new request and write a second
resource — the failure `#170` exists to prevent. `idempotencyKeyFrom` already had
an array branch, but it was dead code because the joined string is a plain
string, so the branch could not fire.

## Decision

A request that carries more than one `Idempotency-Key` header is answered `400
INVALID_IDEMPOTENCY_KEY` before any key is looked up or reserved, and it writes
nothing. Exactly one header is accepted; an absent header keeps the old
behaviour. The guard reads `request.raw.headersDistinct`, the only place Node
keeps the individual header lines, and both write routes call it. The test is a
real socket with two header lines, because `app.inject` cannot carry them.

## Alternatives

- **Join the values and treat the result as the key** (the shipped behaviour).
  Rejected: the key then matches neither header, so a single-header retry is a
  different request and writes again.
- **Take the first value, ignore the rest.** Rejected: the two values can differ,
  and silently choosing one makes the replay depend on header order rather than
  on what the caller sent.
- **Reject only when the joined values differ.** Rejected: a duplicated identical
  header still makes the retry's single-header key a different string, so the
  ambiguity has to be refused, not normalised.
- **Document the joined value as the key.** Rejected: it makes a proxy artefact
  part of the public contract, and a caller cannot deliberately send it.

## Consequences

- A client or proxy that duplicates the header now gets a named `400` instead of a
  silent second write; it has to send one header.
- The guard runs before the reservation, so a refused request leaves no
  `idempotency_keys` row and the corrected retry is a fresh request.
- `INVALID_IDEMPOTENCY_KEY` is a transport-level code in `docs/api.md`'s table;
  a third write route would have to call the same guard.

## Risk and rollback

The change can only refuse requests that carry the header more than once; every
single-header request keeps its current status. The rollback is deleting the two
guard calls (and the helper), which restores the joined-key behaviour; no schema,
migration or stored row changes, and removing the code needs no data step.

## Reconsider when

- A reverse proxy in front of the API starts adding a second `Idempotency-Key`
  line of its own; the answer would then be a proxy fix or an explicit override,
  not a wider acceptance rule.
- `#164` introduces an authenticated client identity whose retries can be
  correlated by something other than the header.
