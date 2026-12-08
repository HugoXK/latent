# 0096 — A read-only jobs view behind a new read scope

- Status: proposed
- Date: 2026-12-08
- Decision owner: Latent Product
- Context issue: #575
- Risk tier: T3 (ruled at `793e3a9`; owner approval required)

## Context

`#575` adds `GET /v1/jobs` and `GET /v1/jobs/:id`: a read-only view of the
incubation queue that already exists in the store (`#184`, `#197`). The queue has
no HTTP surface today; the only `/v1/jobs*` route is the signed runtime callback.

Two facts make the tier a decision rather than a label:

1. A new route must be added to `ROUTE_SCOPES` in `apps/server/src/auth.ts`, the
   table that decides which scope every route requires. A parity test fails if a
   route is missing.
2. A dedicated `jobs` resource has to be added to `PRINCIPAL_RESOURCES` in
   `packages/core/src/principal.ts`, or the route would have to borrow another
   resource's scope.

`AGENTS.md` puts “a vertical pack, an adapter, a UI string” at T1 and “auth” at
T3. The reviewer read the authorization table as auth and refused a T1 label;
the owner then ruled the same way. That ruling is accepted here: the diff
decides which credential reaches a route, so it is an auth change for the tier
even though the mechanism is a read capability behind a new read scope. It does
not change how a caller authenticates, how a token is minted or verified, or
what any existing grant can reach.

## Decision

1. The two routes are read-only and require `jobs:read`. No create, start,
   cancel, retry or delete route ships in this revision (`#577` owns the runner).
2. `jobs` is a resource with exactly one grantable action, `read`. `jobs:write`
   is refused by `parseScope` with `PRINCIPAL_SCOPE_INVALID` instead of becoming
   a syntactically valid grant with no route behind it. `jobs:*` remains valid
   and currently means the same as `jobs:read`; adding a write route must
   explicitly remove `jobs` from `READ_ONLY_RESOURCES` and add the route in the
   same change.
3. The view is not owner-scoped in this revision. The server resolves one
   deployment principal, and the jobs table has no `owner_id` column. This is
   stated in `docs/security.md`, in `docs/api.md`, in both OpenAPI operations and
   in the handler; per-caller tenancy remains `#580`.
4. `checkpoint` and `error` are part of the public read contract. They are
   read-only, carry no credential, and are described as such in the OpenAPI
   schema. A future change that makes them sensitive must version the response,
   not silently remove a field consumers may already read.
5. The diff is **T3 by the owner's ruling**, recorded here rather than left as
   an argument. The question was whether editing `ROUTE_SCOPES` and the scope
   grammar counts as “auth”; the answer at `3f46db6a`/`793e3a9` is yes, because
   the change decides which credential reaches a route. The mechanism is still
   narrow — no authentication factor, no token format, no key material, and no
   change to an existing route's required scope — but the merge therefore needs
   a PASS at the tip **and** an owner-approval line naming that head. This ADR
   does not supply the approval; it records the tier the approval is owed at.

## Alternatives

- **Borrow `ideas:read`.** Rejected: a token that may read ideas would silently
  gain the queue, and the route would have no name of its own in the scope
  vocabulary. It also makes the `jobs:write` problem disappear by hiding the
  resource, not by deciding it.
- **No scope at all; deployment principal only.** Rejected: every `/v1` route
  needs a scope, and an unscoped read of every job is a larger grant than
  `jobs:read`.
- **Ship a write route so `jobs:write` means something.** Rejected for this
  revision: the runner and its pause/resume semantics are `#577`, and a write
  route without those semantics would be a second state machine.
- **Declare T1 and point at the read-only comment.** Rejected: the tier comes
  from the diff, and the diff edits the authorization table.

## Consequences

- A token issuer can grant `jobs:read` without granting idea or claim access.
- `jobs:write` is a parse error until a write route exists; the failure is at
  token mint time, not at request time, so a no-op capability cannot be handed
  out.
- The jobs view publishes `checkpoint` and `error`; that is now a documented
  contract rather than an accident of `return job`.
- The queue still has no owner column. Multi-tenant deployments must not expose
  this route to different tenants until `#580` lands.
- No schema migration and no store write path change: the view reads the
  existing `jobs` table.

## Risk and rollback

The risk is a scope that looks narrower than the data it reaches. The mitigation
is disclosure in four places (security page, API page, both OpenAPI operations)
and the owner-scoping note in the handler. A second risk is scope creep: the
read-only resource guard must not be read as a general per-resource action
matrix; it is one set and one explicit refusal.

Rollback is removing the two routes from `ROUTE_SCOPES`, removing `"jobs"` from
`PRINCIPAL_RESOURCES`, the OpenAPI paths and the client methods. No rows are
written by the view, so no data migration is needed.
