# 0083 — The shipped image may bind publicly, but only with an operator token

- Status: accepted
- Date: 2026-12-07
- Decision owner: HugoXK (owner approval on #510)
- Context issue: #510, with #164 and #454

## Context

The console and the API share one origin, so the container has to be reachable
from outside itself: the image sets `LATENT_HOST=0.0.0.0` and publishes
`EXPOSE 4310` (`Dockerfile`). A local `pnpm dev` run still binds `127.0.0.1`
(`apps/server/src/index.ts:2570`, `LATENT_HOST`).

A public bind is only acceptable if it cannot become an unauthenticated store.
The process therefore refuses to start when the bind is not loopback unless the
operator supplied a bearer token. "Supplied" is the narrow rule: the startup
guard asks `configuredAuthToken`, which calls `resolveAuthFromEnv` with
`generate: false` (`apps/server/src/auth.ts:185-192`, `configuredAuthToken`). A token this process
generated for itself is not an operator decision and does not satisfy the guard;
`LATENT_AUTH=off` does not either. The refusal is `publicExposureProblem`
(`apps/server/src/index.ts:2539-2544`, `publicExposureProblem`), run before the
token is resolved at `apps/server/src/index.ts:2579-2583` (`configuredAuthToken`).

The second guard is the `Host` header. `LATENT_ALLOWED_HOSTS` is a
comma-separated allowlist; loopback names are always admitted, and a foreign
`Host` gets `421 HOST_NOT_ALLOWED` even on a loopback bind, which closes DNS
rebinding (`apps/server/src/index.ts:853-862`, `HOST_NOT_ALLOWED`). The same route table that the
token gate enforces carries the new console routes:
`ROUTE_SCOPES` maps `GET /v1/verticals` and
`POST /v1/verticals/igem/components` to `ideas:read`
(`apps/server/src/auth.ts:280-311`, `ROUTE_SCOPES`). The route's admission and its scope are one
decision, reviewed together.

## Decision

The image keeps `LATENT_HOST=0.0.0.0` and `EXPOSE 4310`. A non-loopback bind is
allowed only when the operator configured `LATENT_AUTH_TOKEN` (at least 16
characters) and `LATENT_ALLOWED_HOSTS`; otherwise the process exits at startup.
The `Host` allowlist applies in both modes, and every `/v1` route, including the
two vertical-catalogue routes above, is covered by `ROUTE_SCOPES`.

The bind default and the token rule are not changed by this record; they are
documented here because the image's default posture is a deployment decision,
not an `ENV` detail.

## Alternatives

**Loopback-only default in the image.** Rejected. A container whose only bind is
`127.0.0.1` is unreachable from outside its own network namespace, so every
container deployment would have to override the image default. That moves the
same decision to an undocumented override while making the shipped image look
safer than the compose file actually runs it. The failure mode is worse: an
operator who overrides the bind by hand is less likely to remember the token and
Host guards than an operator who is forced through the documented pose.

**Public bind with the existing generated token.** Rejected. `resolveAuthFromEnv`
can create `data/runtime/auth-token` on first start; accepting that token would
turn "the process generated a secret" into "the operator made an exposure
decision." The `generate: false` rule keeps the two apart.

**A separate deployment-only image or an opt-in build flag.** Rejected for this
change. It adds a second artifact to test and leaves the default image's exposure
ambiguous; the startup refusal is a smaller, inspectable boundary.

## Consequences

- `docker run` without `-e` now exits instead of serving an open port. That is
  deliberate, and `apps/server/test/deployment.test.ts` starts a real process to
  assert it.
- `LATENT_AUTH=off` remains a local convenience but is not a public-exposure
  bypass: a non-loopback bind still refuses it.
- Single-tenant is unchanged: one shared token, one store, no tenant column and
  no encryption at rest (#165, #168). A token holder reads every idea its scopes
  allow. This ADR makes the public bind defensible, not multi-tenant.
- The `Host` allowlist is not a substitute for TLS or for per-caller identity; it
  is a DNS-rebinding and stray-vhost guard.

## Risk and rollback

The risk is an operator who exposes the port and treats "the process started" as
"the deployment is safe." The startup refusal, the host `421`, and the route
scopes are the three controls; none is a model decision. To roll back the
exposure posture, restore a loopback-only default in `Dockerfile` and update
`deploy/README.md`, `docs/security.md` and this record in one diff; do not
weaken the token or host checks while the image still binds `0.0.0.0`.

## Reconsider when

- The store gains tenant isolation or encryption at rest (#165, #168), which
  changes who may share a deployment.
- A hosted offering needs per-caller credentials rather than one shared token.
- The container platform starts injecting a token or a proxy identity that the
  startup guard can trust without an operator setting `LATENT_AUTH_TOKEN`.
