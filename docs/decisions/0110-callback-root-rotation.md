# Callback root-key rotation

- Status: accepted for implementation, T3 review pending
- Date: 2026-12-29
- Owner: HugoXK

## Context

`POST /v1/jobs/callback` verified one root secret, so an operator could not
rotate `LATENT_CALLBACK_SECRET` without a window where callbacks signed by the
old secret fail.

## Decision

`buildServer` builds a closed root-key map once at boot: the current root
(`callbackSecret` / `LATENT_CALLBACK_SECRET`, key ids from `callbackKeyIds`,
default `v1`) plus an optional previous root (`callbackPreviousSecret` /
`LATENT_CALLBACK_SECRET_PREVIOUS`, key id `callbackPreviousKeyId` /
`LATENT_CALLBACK_PREVIOUS_KID`, default `v0`). An empty or absent previous
secret is no key, never an empty secret. Blank key ids, and a previous root
without a current root, are refused at boot with an error naming the configured
field(s). Duplicate key ids across the sets and root secrets shorter than
`MIN_ROOT_SECRET_LENGTH` are refused at boot.

The callback route selects exactly one root by `x-latent-kid` and derives the
job secret with that kid; it never tries every secret. Unknown kid and bad
signature keep the existing `401 CALLBACK_SIGNATURE_INVALID` /
`CALLBACK_KID_UNKNOWN` mapping. The replay guard remains the single
`completeJobOnce` transaction in `callback_nonces`, so a nonce spent under one
kid is `409 CALLBACK_REPLAYED` under the other. Secrets are never logged or
echoed in error bodies.

## Auth surface and rotation story

Only the callback route and its root-key configuration change; no other auth
surface changes. To rotate, an operator sets the old root as
`LATENT_CALLBACK_SECRET_PREVIOUS` with its kid, sets the new root as
`LATENT_CALLBACK_SECRET` with a new kid, restarts, and later removes the
previous root to revoke the old key.
