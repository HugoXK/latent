# Runtime contract (FlyBot-compatible)

- Status: implemented (`v0.4`), live FlyBot integration is operator work
- Date: 2026-11-27
- Owner: HugoXK

Latent schedules incubation through the `AgentRuntime` port. The shipped
`HttpAgentRuntime` implements a small HTTP contract that FlyBot or another
scheduler can expose. The core sends a job descriptor, never a model key.

## Configuration

```sh
LATENT_RUNTIME=flybot          # or none/local for the in-process no-op
LATENT_RUNTIME_URL=https://flybot.example
LATENT_RUNTIME_TOKEN=<runtime-scoped token>
LATENT_CALLBACK_URL=https://latent.example/v1/jobs/callback
```

`LATENT_RUNTIME=none` (or empty) uses the local no-op runtime. Setting `flybot`
without both the URL and token throws `RUNTIME_CONFIG_INCOMPLETE`; there is no
silent fallback. The CLI records a failed job if the runtime rejects or times out.

## Endpoints

```http
POST /v1/jobs
Authorization: Bearer <runtime token>
Idempotency-Key: <job id>
Content-Type: application/json

{
  "id": "job_01h...",
  "kind": "incubate",
  "payload": {
    "seed": { "type": "idea", "id": "idea_01h..." },
    "budget": 5,
    "since": null,
    "callback": {
      "url": "https://latent.example/v1/jobs/callback",
      "job_id": "job_01h..."
    }
  }
}
```

```json
{ "ref": "fly_job_01h..." }
```

```http
POST /v1/jobs/{ref}/cancel
Authorization: Bearer <runtime token>
```

The adapter accepts `{ "ref": "..." }` or `{ "id": "..." }`. A non-2xx response
is `RUNTIME_HTTP_ERROR`; a missing ref is `INVALID_RUNTIME_RESPONSE`; a timeout is
`RUNTIME_TIMEOUT`. The token is redacted from error text.

## Signed callback

The runtime (or the process that owns the result) signs the raw body:

```text
job_secret = HMAC-SHA256(root_secret, "latent-callback:" + job_id)
signature  = HMAC-SHA256(job_secret, job_id + "." + timestamp + "." + raw_body)
```

Send `X-Latent-Timestamp` and `X-Latent-Signature`. Verify with:

```ts
import { verifyJobCallback } from "@latent/adapters";

const ok = verifyJobCallback({
  secret: process.env.LATENT_CALLBACK_SECRET!,
  jobId,
  timestamp,
  body: rawBody,
  signature,
});
```

A wrong job id, a tampered body, a missing nonce, a timestamp more than 5 seconds
in the future and one older than 300 seconds are rejected; the signature covers a
length-prefixed canonical form, so dot-collision pairs cannot substitute a body.
The verifier **requires** a seen-nonce set; without it the call throws
`CALLBACK_GUARD_REQUIRED` rather than accepting a replay. The callback route must
persist the set (or `callbackSignatureHash`) against the job's terminal state. The
comparison is constant-time.

The base URL and callback URL must be `https:` (loopback is the only exception),
userinfo is rejected and requests use `redirect: "error"`, so the runtime token cannot be
carried over clear text or a redirect. `LATENT_RUNTIME` accepts only an empty kind
with a URL pair, `flybot`, `none` or `local`; anything else fails closed.

## Core seam

The use case is `createApplication({ runtime })` then
`startIncubation(ideaId)`. It requires the idea to exist, generates one
`job_<...>` id, and calls `runtime.schedule` with only `{ id, kind: "incubate",
payload: { seed: { type: "idea", id }, since } }` — no model key, no user token,
no fragment text. Only after the runtime accepts the job does the core write one
`job.scheduled` event (`data: { job_id, ref }`, at the injected clock value). A
rejected `schedule` rejects the use case and writes no event, and a core with no
runtime configured refuses with `RUNTIME_UNAVAILABLE` instead of queueing a local
job nobody runs. Queueing, the job state machine and the signed callback route
stay outside this seam (`#183`, `#184`, `#197`, `#202`).

## Boundary

- The runtime receives the runtime-scoped token and a job descriptor.
- The descriptor is allowlisted (`seed {type,id}`, `budget`, `since`), rejects
  unknown fields and is capped at 64 KiB, so private fragment text cannot reach
  the sent body. The model key and user token never enter the adapter.
- A runtime failure marks the job `failed` and records a `job.failed` event.
- CI uses a fake fetch and the recorded fixture
  `data/fixtures/runtime/flybot-contract.json`; it does not call a live FlyBot.

## The job runner

A queued job moves only when a process runs the queue, and that process is
opt-in:

```sh
LATENT_JOB_RUNNER=1            # start the consumer; unset or 0 leaves jobs queued
LATENT_MAX_OPEN_JOBS=3         # optional; a claim above this cap is refused and logged
```

The runner (`apps/server/src/job-runner.ts`, `#577`) reclaims what a dead process
left `running`, then claims one queued job per tick with `claimNextJob()`, checks
the job's `job_budget` ledger **before** calling the runtime, and submits through
the configured `AgentRuntime`. A transport failure goes back through
`scheduleRetry()` — the exponential delay and the dead letter are the store's, not
a second copy in the server — and a submitted job is touched on idle ticks so the
stale-time sweep can still tell a slow runtime from a dead process.

Completion belongs to the signed callback: `POST /v1/jobs/callback` spends the
nonce and flips the status in one transaction (`#183`). The runner never writes
`done` and never applies an incubation result; the callback body carries a status,
not a result document, and inventing a second writer to the idea is exactly what
`docs/decisions/0092-job-runner.md` refuses to do.
