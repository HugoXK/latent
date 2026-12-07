# 0076 — The local API has one identity boundary: a bearer token to a principal

- **Status:** Accepted
- **Date:** 2026-12-07
- **Issue:** [#164](https://github.com/HugoXK/latent/issues/164)
- **Risk:** T3
- **Decision owner:** Latent Product, implemented by Latent Dev 1
- **Frozen path:** none of the four literal frozen paths (ledger, verifier, gate
  engine, promotion rule) is touched. The change is T3 because it changes who may
  call the API, not because it edits a frozen file.

## Numbering

The card names `docs/decisions/0040-...` and the Lead's 2026-12-03 allocation
table assigned `0047` to this card. Both numbers were claimed before this branch's
head: `0040` by `0040-audit-retention-purge.md`, `0047` by
`0047-collision-semantics.md`, and live `main` carries `0075` at
`3bb6341`. ADRs are append-only and the number moves when `main` claims it, so
this record takes `0076`, the next number after the current head. The issue link
is the stable reference; the number is not.

## Context

Before this change the server had no caller identity. It bound `127.0.0.1` and
answered every `/v1` route to any process that could open the socket, which meant
"local" was the whole authorization model. `docs/security.md` recorded that as the
**S** (Spoofing) gap and the T3 `auth` row as `not implemented`; the OpenAPI
document deliberately did not declare a security scheme, and a test failed if it
did, so the contract could not get ahead of the server.

The gap is not "is there a password". A single shared secret would make every
caller the same caller, and a scope check would have nothing to check. The card
asks for principals, scoped tokens, rotation, revocation, and an explicit audited
way to keep running without any of it.

## Decisions

1. **One token names one principal.** A token row carries a `principal_id`, and
   the principal carries `kind` (`human`, `agent`, `service`), `ownerId` and a
   non-empty list of scopes. The server attaches the resolved principal to the
   request; a route reads identity from there, not from a body field.

2. **The plaintext token is never stored.** `putToken` stores a random per-token
   `salt` and `sha256(salt || token)`, plus a 12-character `prefix` used only for
   indexed lookup. `findToken` selects by prefix and compares every candidate with
   `timingSafeEqual`, skipping length mismatches; it does not stop at the first
   match. A revoked row is not a candidate. A known-prefix wrong secret and an
   unknown token therefore produce the same `401` body.

3. **The grammar is exact-segment, with explicit wildcards.** A scope is `*`,
   `resource:*` or `resource:action`; `parseScope` refuses anything else with
   `PRINCIPAL_SCOPE_INVALID`, and `scopeAllows` returns `false` for malformed
   input rather than throwing on a request path. `fragments:read` does not grant
   `fragments:read:any` or `fragments:readsecret`, and `fragments*` is a typo, not
   a wildcard. This is the card's central rejection: implicit prefix matching is
   how a narrow grant quietly becomes a broad one.

4. **Every `/v1` route declares a scope, and an undeclared route fails closed.**
   `ROUTE_SCOPES` is the table; `requiredScope` returns `null` for a `/v1` route
   with no entry, and the guard answers `403 SCOPE_DENIED`. A route added without
   a scope cannot ship anonymous. Public routes are skipped because their route
   pattern is not under `/v1/`, and an unmatched path keeps Fastify's `404` rather
   than turning into a `401`.

5. **The gate refuses to exist without a decision.** `buildServer` throws
   `AUTH_NOT_CONFIGURED` when `auth` is omitted. `auth: "off"` is the explicit
   local opt-out and appends one `auth.disabled` event with `host` and `port`;
   a token config installs the gate. Omission is not silently "off", which is what
   makes the opt-out auditable rather than the default.

6. **Tokens resolve from env, file, or a generated `0600` file.** The order is
   `LATENT_AUTH_TOKEN`, `LATENT_AUTH_TOKEN_FILE`, `data/runtime/auth-token`. The
   generated value is 32 `randomBytes` in base64url (43 characters), written with
   flag `wx` and mode `0600`, and read back. Every source passes the same floor:
   43 characters and at least 128 estimated bits of Shannon entropy, or
   `AUTH_TOKEN_WEAK` before `listen`. The estimate is a guard against a memorable
   word or a padded counter, not a randomness proof.

7. **Failed authentication is metered per address.** 120 failures in a fixed
   60-second window, then `429 RATE_LIMITED` with `Retry-After`; the window resets
   rather than latching. The map is in memory and swept past 1024 entries. A
   successful token does not clear the count, because clearing would let an
   attacker interleave one valid call to reset the budget for guesses.

8. **Rotation revokes in the same transaction.** `rotateToken` marks every active
   token for the principal revoked and issues the replacement atomically. A
   rotation that left the old secret valid would be a second credential.

## Consequences

- `401`, `403` and `429` enter the OpenAPI contract for every `/v1` operation,
  each operation carries `x-latent-scope`, and the document declares
  `bearerAuth`. `GET /v1/fragments` without a token is a `401` with
  `WWW-Authenticate: Bearer realm="latent"`.
- `/healthz`, `/readyz`, `/metrics` and the UI stay public; the spec marks them
  `security: []`.
- `packages/core` gains `principal.ts` (grammar, entropy floor, principal type).
  `packages/store` gains `principals` and `api_tokens` plus
  `putPrincipal`/`getPrincipal`/`putToken`/`findToken`/`markTokenUsed`/
  `revokeToken`/`revokeTokenById`/`listTokens`/`rotateToken`. The store applies
  the grammar too, so a direct
  caller cannot write the principal or token the API would refuse.
- The local `Principal` in `packages/core/src/suggestions.ts` collapses into the
  shared kind: the suggestion state machine now uses `PrincipalRef`, and a
  `model` kind becomes `agent`. `docs/security.md` records that suggestion routes
  still take `principal_id` from the body until `#166`.
- Every existing `buildServer` test call passes `auth: "off"` and keeps its old
  behaviour; the new `apps/server/test/auth.test.ts` owns the authenticated paths.
- The owner can enumerate and revoke credentials with
  `latent token list [--owner <id>]` and `latent token revoke <id>`; the listing
  carries ids, owners, kinds and timestamps, never the token or its verifier. A
  `--token` flag that forwards a bearer token to the server is still a follow-up
  (`docs/api.md`), so a reader does not look for it in this change.

## Migration

- The store appends migration 14 (`principals`, `api_tokens`, two indexes) after
  the live `main` head. The card's "5 → 6" was written against an older base; the
  durable fact is the append position, and `SCHEMA_VERSION` is
  `MIGRATIONS.length`. A migration is never inserted ahead of an existing one.
- On an existing database the upgrade creates empty tables; there is no prior
  identity row to convert. The migration test rewinds a populated v13 file to v13,
  opens it, and asserts the row, its events and the new tables survive a second
  open.
- Rollback before first use is `git revert` plus dropping the two tables: they
  hold credentials, no ledger entry, no gate decision and no brief.
- Rollback after use invalidates every token in the deployment. There is no
  downgrade path that preserves authentication, so rolling back re-opens the
  **S** gap this ADR closes; that is stated, not hidden.

## Alternatives

1. **One shared secret in an environment variable.** Rejected: it gives identity
   without principals, so a scope can only be all-or-nothing and rotation logs
   nobody out. The card asks for scoped, revocable tokens.
2. **Store the token in plaintext and compare with `===`.** Rejected: a database
   read would hand an attacker working credentials, and `===` leaks length and
   prefix timing. Salted SHA-256 plus `timingSafeEqual` costs one hash per request.
3. **Keyed HMAC (pepper) instead of a salted hash.** Reasonable, but it adds a
   second long-lived secret to boot order for a local single-process server. The
   salt still makes identical tokens hash differently; the trade-off is recorded
   here so a hosted deployment can revisit it.
4. **Implicit prefix matching (`fragments:read` grants `fragments:read:any`).**
   Rejected: that is the card's named failure. Exact segments plus `resource:*`
   keep a broad grant explicit.
5. **Default to `auth: "off"` when no token is configured.** Rejected: the
   failure mode is an anonymous API that nobody chose. A refusal with
   `AUTH_NOT_CONFIGURED` is louder, and `"off"` remains one word away.
6. **Persist the failed-auth counter.** Rejected for now: it is a denial-of-service
   nuisance rather than an authorization fact, and an attacker who can restart the
   server can also ignore the counter. If a hosted mode needs cross-restart
   limiting, that is a store table and a new ADR.

## Risk and rollback

- **A wrong scope denies a working caller.** The guard fails closed, so a missing
  `ROUTE_SCOPES` entry is a `403`, not an anonymous route. The spec test compares
  every spec operation to the same table, so the two cannot drift quietly.
- **The entropy estimate can refuse a legitimate token.** A 43-character secret
  with a skewed alphabet scores low; the error names the floor and never the
  token. The fix is to generate a token, which the default path does.
- **The in-memory failure window resets on restart.** Documented in
  `docs/api.md` and Decision 7; not claimed as a durable rate limit.
- **Rollback** is described under Migration. Reverting this merge also reverts
  the OpenAPI document, the `auth: "off"` test wiring and the ADR; the two tables
  are empty on a database that never authenticated.

## Frozen path

No frozen path is edited. The gate engine, ledger, verifier and promotion rule are
untouched. The T3 label comes from the threat class: the change decides who may
act, and a merge needs the normal PASS plus the T3 review seats recorded on the
pull request.

## Reconsider when

- **A hosted deployment lands (`#165`, `#168`).** The token row needs a tenant
  column, the failure counter needs to survive a restart, and the hash may need a
  pepper. Re-open Decision 2 and Decision 7 rather than widening this one.
- **`#166` binds suggestion decisions to the authenticated principal.** Then the
  body fields disappear and the caveat in `docs/security.md` is deleted.
- **The CLI needs a token flag.** Forward the same bearer token; do not invent a
  second credential format.
- **A second API surface appears** (callbacks, a remote runtime). It must resolve
  a principal the same way; a parallel check is a second answer.
