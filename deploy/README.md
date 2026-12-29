# Deploying Latent

The public shape is **one Latent process, one SQLite file, one shared bearer
token, behind a TLS-terminating proxy**. It is intentionally small: there is no
account system or per-tenant isolation yet (#164, #454), so treat a deployment as
an invite-only workbench rather than a multi-user service. The bind default and
the token gate are recorded in [ADR 0083](../docs/decisions/0083-server-exposure.md).

## What is required

| Variable | Why |
|---|---|
| `LATENT_AUTH_TOKEN` | Bearer token for the console and every data route. Refused with `AUTH_TOKEN_WEAK` unless it has **at least 43 characters and at least 128 estimated bits of entropy**; `node -e "console.log(require('crypto').randomBytes(32).toString('base64url'))"` produces one that passes. The static shell, `/healthz` and `/readyz` stay public; every `/v1` route, `/v1/verticals` included, needs the token. |
| `LATENT_ALLOWED_HOSTS` | Comma-separated public hostnames. The server answers `421 HOST_NOT_ALLOWED` to anything else, which blocks DNS-rebinding and stray vhosts. |
| `LATENT_HOST=0.0.0.0` | Bind inside the container. A non-loopback bind without the two values above is a startup error. |
| `LATENT_DB_PATH=/data/latent.sqlite` | SQLite lives on the persistent volume. |
| `LATENT_TRUST_PROXY=true` | Only with the bundled Caddy, which overwrites `X-Forwarded-For`. Do not enable it when clients can reach the app directly. |

Generate the token:

```sh
node -e "console.log(require('crypto').randomBytes(32).toString('base64url'))"
```

## First deploy

```sh
cp .env.example .env
# edit .env: LATENT_AUTH_TOKEN, LATENT_ALLOWED_HOSTS=latent.hugoxk.online,
#            LATENT_DOMAIN=latent.hugoxk.online, model settings if any
docker compose -f deploy/docker-compose.yml up -d --build
docker compose -f deploy/docker-compose.yml ps
curl -fsS https://latent.hugoxk.online/healthz
```

Point the DNS `A`/`AAAA` record at the host before starting Caddy; it obtains the
certificate on first request. Ports 80 and 443 must be reachable.

Open `https://latent.hugoxk.online/`, press **Access**, and paste the bearer
token. It is kept in the tab; **Remember on this device** uses `localStorage`.
There is one token for every user, so rotate it when someone leaves.

The console is the product: capture a fragment, pick a scenario (iGEM, research,
startup or grant), answer the interview, decide assumptions and gates, then
compile and export the brief. The **Plan** tab is a projection, not a stored
record; an iGEM timeline is labelled *illustrative* because it is simulated from
a task template, not from a real season.

## Reverse proxy

`deploy/Caddyfile` is the supported proxy. If you already run nginx or another
proxy, forward to `latent:4310`, preserve the `Host` header, set
`X-Forwarded-For`/`X-Forwarded-Proto`, and keep `LATENT_TRUST_PROXY=true` only if
that proxy overwrites the forwarded chain.

The app sets its own CSP, `X-Content-Type-Options`, `Referrer-Policy` and
`X-Frame-Options`. Caddy adds HSTS. Do not add a second CSP that relaxes the
app's.

## Backup and restore

SQLite is one file. Stop writes before copying it:

```sh
docker compose -f deploy/docker-compose.yml stop latent
docker run --rm -v latent_latent-data:/data -v "$PWD":/backup alpine \
  tar czf /backup/latent-$(date +%F).tgz -C /data .
docker compose -f deploy/docker-compose.yml start latent
```

The volume name is prefixed by the compose project; check `docker volume ls` if
it differs. Restore is the same tar unpacked into the volume while the service is
stopped.

## Updating

```sh
git pull
docker compose -f deploy/docker-compose.yml up -d --build
```

The image runs `pnpm build` in a builder stage and starts
`apps/server/dist/index.js` as the unprivileged `node` user. `HEALTHCHECK` calls
`/healthz`; `SIGTERM` drains in-flight requests before closing SQLite.

## Limits you should know

- **Encryption is opt-in.** The example config sets no key, so the SQLite file
  and its payloads are plaintext and filesystem permissions are the boundary.
  Set `LATENT_STORE_KEK` (or a 0600 `LATENT_STORE_KEK_FILE`) and envelope
  encryption seals the store payloads (#168). Captured media blobs are not
  encrypted yet (#582). Do not store sensitive private fragments on a shared
  host without a key; even with one, blobs are still plaintext.
- **One shared token, no accounts.** Anyone with the token can read every idea in
  the store. Rows are owner-scoped (#165) and a gate decision records the
  `principal_id`/`principal_kind` that made it (#166), but the server still
  serves one deployment owner. Per-caller tenancy is #580.
- **Loopback-only is the default.** Running `pnpm dev` binds `127.0.0.1`; the
  public checklist above is what changes that.
- **A template reconstructor is the default.** `LATENT_RECONSTRUCTOR=model` needs
  a provider and refuses private fragments unless `LATENT_MODEL_SEND_PRIVATE=true`.
  A deployment that claims model-quality reconstruction must set it explicitly.
- **The store is single-writer.** Do not scale the service to more than one
  replica against the same volume.

## Local container check

```sh
docker build -t latent .
docker run --rm -p 4310:4310 \
  -e LATENT_HOST=0.0.0.0 \
  -e LATENT_AUTH_TOKEN="$(node -e "console.log(require('crypto').randomBytes(32).toString('base64url'))")" \
  -e LATENT_ALLOWED_HOSTS=localhost \
  -v latent-data:/data \
  latent
```

Without the token and allowlist this command exits at startup by design.
