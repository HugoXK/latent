# GitHub workspaces

- Status: accepted for local implementation, T3 review pending
- Date: 2026-12-22
- Owner: HugoXK

## Context

The original API authenticates a deployment token and constructs a service with
one owner. A browser needs individual sign-in and explicit membership before a
team can share records. There is no safe implicit owner for an existing store.

## Decision

[The workspace server](../../apps/server/src/workspaces.ts) accepts GitHub OAuth
authorization codes using browser-bound, single-use state and S256 PKCE. It
requests no repository scopes. It reads the authenticated user's numeric ID,
discards the GitHub credential, and stores a keyed HMAC-SHA256 tag of a random
12-hour session handle in accounts.sqlite. Cookies carry only opaque random
handles. The tag key comes from LATENT_WORKSPACE_PEPPER; when it is unset, a
random per-process value is used and sessions end at restart. Each workspace
database gets a server-generated random hex filename recorded in
accounts.sqlite; the filename is never derived from the workspace header. The
cookie is HttpOnly, SameSite=Lax and Secure on HTTPS. Mutations require the configured Origin. The Host must match too.

The user selects a workspace per tab. The account and workspace headers are
consistency checks. Each request resolves the session and rechecks membership
before routing to a private Fastify instance with a workspace-specific SQLite
file, audit stream and index. The internal API binds each member to a human
principal. Team owners invite registered numeric IDs, revoke pending invitations
or remove members. Acceptance consumes a pending invitation. Members can read
and edit all team records. Personal data stays in the account's personal database.

## Configuration and migration

Create a [GitHub OAuth app](https://docs.github.com/en/apps/oauth-apps/building-oauth-apps/creating-an-oauth-app).
For local use set its callback to http://127.0.0.1:4310/auth/callback.
Supply LATENT_GITHUB_CLIENT_ID and LATENT_GITHUB_CLIENT_SECRET through the process
environment and run `pnpm dev`. Never commit the secret. For deployment set
LATENT_ORIGIN to the exact HTTPS origin without a trailing slash and register
that origin plus /auth/callback. Preserve Host at the TLS proxy and keep the
upstream private. Exclude callback queries, cookies and credentials from logs.

Back up the entire LATENT_WORKSPACE_DIR (default data/runtime/workspaces) while
stopped. First launch creates new databases. No existing fragment or local
token is imported. Removing the GitHub credentials and LATENT_ORIGIN restores
legacy API startup. The old database remains separate.

## Consequences

This deployment runs in one process. Templates are the default. In model mode,
LATENT_MODEL_WORKSPACES explicitly lists eligible workspace IDs. All members
of a listed team can use its budget. Personal spaces additionally require
LATENT_MODEL_SEND_PRIVATE=true. A model submission requires a confirmation
header. Each workspace has separate usage accounting and budget enforcement. Job callbacks and workers
are unavailable. The user directory and membership metadata require filesystem
protection. Any GitHub account can sign in and create a workspace. Limit access
and storage at deployment. Removing a member denies future calls but cannot
recall previously viewed data. The browser does not persist team planner drafts.
Tests use simulated GitHub profiles and real temporary SQLite stores.
