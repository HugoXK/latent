# API and CLI contract

- Status: implemented (`v0.2 alpha`)
- Date: 2026-11-25
- Owner: HugoXK

The HTTP API and the CLI share one contract. The CLI is a thin client; anything the
CLI does, the API can do. The OpenAPI 3.1 document ships in `v0.2`.

## Conventions

- Base URL: `http://127.0.0.1:4310` for a local install.
- Content type: `application/json; charset=utf-8`.
- IDs: prefixed and URL-safe, for example `frg_01h...`, `idea_01h...`,
  `clm_01h...`, `gate_01h...`, `brf_01h...`.
- Timestamps: RFC 3339, UTC.
- Versioning: the path carries the major version (`/v1`); additive fields do not
  bump it.
- Idempotency: `Idempotency-Key` on `POST /v1/fragments` and `POST /v1/ideas`; a
  retry with the same key and the same body replays the first answer instead of
  writing a second row. See `## Idempotency` below.
- Pagination: `?limit=50&cursor=...` on the two list routes; see `## Pagination`
  below.
- Rate limits: the public routes are limited per client address, and `/v1` counts
  failed authentications; see `## Rate limits` below. The per-caller budgets of a
  hosted install are under `## Quotas`.
- Errors: a JSON body `{ "error": { "code", "message", "details" } }` with a stable
  `code`. The **transport** table below is the contract for refusals the server
  makes before or around a handler; refusals a handler makes on purpose are listed
  after it, because they name the resource they are about.

  | Status | `code` | When |
  |---|---|---|
  | 400 | `MALFORMED_JSON` | the body is not JSON |
  | 400 | `INVALID_INPUT` | a field has the wrong type, with `details` naming each path |
  | 400 | `INVALID_QUERY` | a query parameter is outside its documented set |
  | 400 | `INVALID_IDEMPOTENCY_KEY` | more than one `Idempotency-Key` header was sent |
  | 400 | `INVALID_URL` | the request URL is malformed |
  | 401 | `AUTH_REQUIRED` | no bearer token, or one the store does not recognise; the reply carries `WWW-Authenticate: Bearer realm="latent"` |
  | 403 | `SCOPE_DENIED` | the principal does not hold the route's required scope |
  | 404 | `NOT_FOUND` | the fragment or idea does not exist |
  | 404 | `ROUTE_NOT_FOUND` | the method and path match no route |
  | 408 | `REQUEST_TIMEOUT` | the handler did not finish within its deadline |
  | 413 | `PAYLOAD_TOO_LARGE` | the body exceeds the limit |
  | 415 | `UNSUPPORTED_MEDIA_TYPE` | the `Content-Type` is not JSON |
  | 429 | `RATE_LIMITED` | more than 120 failed authentications from one address in a minute; `Retry-After` says when the window resets |
  | 500 | `INTERNAL` | anything unclassified; the message is exactly `internal error` |

  A 4xx a handler throws with a `statusCode` keeps its status and its message, so
  the caller sees the application's words rather than `INTERNAL`.

  Application refusals are produced by the handler that knows the resource. The
  status is the contract; the message is not:

  | Status | `code` | Named by |
  |---|---|---|
  | 400 | `INVALID_KIND`, `INVALID_MEDIA`, `UNKNOWN_VERTICAL`, `INVALID_IDEA`, `INVALID_FRAGMENT`, `INVALID_MIN_SCORE`, `INVALID_CONSTRAINT`, `INVALID_GATE_STATUS`, `INVALID_ASSUMPTION_STATUS`, `INVALID_ASSUMPTION_TARGET`, `INVALID_CONFIDENCE`, `INVALID_CONSTRAINT_ANSWER`, `INVALID_BSL`, `RUNTIME_UNAVAILABLE`, `APPROVAL_REQUIRED`, `INVALID_PRINCIPAL` | the route or the use case that read the argument; the gate engine for a waiver missing its reason or its approval id; the write routes (suggestions, the gate decision and the two claim writes), when a body `principal` is malformed |
  | 403 | `HUMAN_REQUIRED`, `PRINCIPAL_MISMATCH` | the gate engine, when a non-human principal tries to pass or waive a gate, and the biosafety admission for a non-human override; the write routes (suggestions, the gate decision and the two claim writes), when a well-formed body principal disagrees with the bearer token |
  | 404 | `NOT_FOUND` | a route or the application, with the id in the message |
  | 409 | `ILLEGAL_TRANSITION`, `NO_HYPOTHESES`, `BLOCKING_ASSUMPTIONS`, `BLOCKING_CONSTRAINTS`, `MODEL_BUDGET_EXCEEDED`, `IDEMPOTENCY_CONFLICT`, `IDEMPOTENCY_IN_PROGRESS` | the state machine, the model budget, the idempotency key |
  | 422 | `BIOSAFETY_BLOCKED`, `BRIEF_VALIDATION_FAILED`, `DIVERSITY_TOO_LOW`, `DUPLICATE_VARIANTS` | the biosafety verdict, the brief compiler, the diversity gate |

  `FRAGMENT_IN_USE` is not in this table: only the CLI produces it, on
  `latent delete` of a fragment an idea still cites (exit `1`), and no HTTP route
  answers it.

  Five seconds of silence from a client closes the connection, and a keep-alive
  socket serves at most 1000 requests. `SIGTERM` and `SIGINT` close the listener,
  let the in-flight request finish, close the store and exit 0.

  An unknown route (`GET /nope`) and an undeclared method (`DELETE /v1/fragments`)
  answer `404` with `ROUTE_NOT_FOUND`; a malformed URL (`GET /%`) answers `400`
  with `INVALID_URL`. Each uses the envelope above, so no Fastify body escapes for
  those refusals. A `405` with `Allow` remains a follow-up because the router does
  not expose the method list here.

## Idempotency

`POST /v1/fragments` and `POST /v1/ideas` accept an `Idempotency-Key`. The first
request with a key stores its answer; a retry with the same key and body gets that
answer back — same status, same JSON, plus `Idempotency-Replayed: true` — and
writes nothing again. Without the header every request writes, as before.

| Situation | Answer |
|---|---|
| Same key, same body | the first answer, `Idempotency-Replayed: true` |
| Same key, different body | `409 IDEMPOTENCY_CONFLICT`, nothing written |
| Same key while the first request runs | the retry waits up to five seconds, then `409 IDEMPOTENCY_IN_PROGRESS` |
| Same key after 24 hours | the row is dropped; the retry is a fresh request |

The key is the caller's, scoped to one route; the server never generates one, and
an empty header reads as absent. The body is fingerprinted as canonical JSON —
object keys sorted, array order kept — so a retry re-serialized with another field
order is still the same request. The key is reserved **before** the work starts; a
body refused before the reservation, or a write that throws, releases it, so a
corrected retry is a fresh attempt. The route's durable rows and the stored answer
are one store transaction: if completion fails, the request returns `500` and
commits none of its rows; the key is released, so a same-key retry is a fresh
attempt.

A well-formed request that carries more than one `Idempotency-Key` header is
`400 INVALID_IDEMPOTENCY_KEY`: Node joins duplicate header lines before the
handler sees them, so the joined string is a key that matches neither value, and
a retry that sends the header once would be a new key. Send one header.

## Pagination

`GET /v1/fragments` and `GET /v1/ideas` take `limit` (an integer 1..200, default
50) and `cursor`, and return `items` plus `next_cursor`.

- Order — `captured_at DESC, id DESC` for fragments; ideas on
  `COALESCE(updated_at, created_at, '') DESC, id DESC`.
- `next_cursor` — opaque base64url of `created_at,id`, the last row's position,
  `null` at the end; pass it back verbatim. The walk is keyset, not offset, so a
  row deleted between pages does not shift the next one.
- A cursor that does not decode to `(created_at, id)` is `400 INVALID_QUERY` with
  `details.parameter: "cursor"`; a `limit` that is not an integer in range is the
  same code with `details.parameter: "limit"`.
- `status` on `/v1/ideas` is one of the nine idea statuses and filters before the
  page boundary; a value outside them is `400 INVALID_QUERY` with
  `details.parameter: "status"`.

The OpenAPI document does not describe `cursor` yet (`#262`).

## Rate limits

The public routes — `/healthz`, `/readyz`, `/metrics`, `/`, `/index.html`, `/ui*`,
`/assets/*` — allow 60 requests a minute per client address; the 61st is
`429 RATE_LIMITED` with `Retry-After` in whole seconds. The window is fixed and
per address, and the map is swept past 1024 entries.

`/v1/*` has a separate budget for failed authentication: 120 failures from one
address in a minute, then `429 RATE_LIMITED` with `Retry-After`. A successful
token resets nothing, and the count is in memory, so a restart clears it. The
per-caller budget of a hosted install is under `## Quotas`.

## Auth

Every `/v1` route requires a bearer token. The server resolves the token to a
`Principal` and the principal's scopes decide the answer; the route's scope is
in `x-latent-scope` in the OpenAPI document and in `ROUTE_SCOPES`
(`apps/server/src/auth.ts`).

- **Token sources**, in order: `LATENT_AUTH_TOKEN`, `LATENT_AUTH_TOKEN_FILE`, then
  `data/runtime/auth-token`. A missing default file is created with 32 random bytes
  and mode `0600`. The token must be at least 43 characters and pass the entropy
  floor (`AUTH_TOKEN_WEAK` otherwise).
- **Storage**: only a salted SHA-256 verifier and a non-secret prefix are stored;
  the plaintext token is never in the database.
- **Rotation and revocation**: `rotateToken` revokes every active token for the
  principal and issues one replacement in the same transaction; `revokeToken` keeps
  the row so the audit trail can name it.
- **Owner CLI**: `latent token list [--owner <id>]` prints each row's id, owner,
  kind, creation time, last use and revocation time, never the token or its hash.
  `latent token revoke <id>` retires one row by that id; the owner's other tokens
  keep working, and an unknown id exits `2` (`NOT_FOUND`).
- **Opt-out**: `LATENT_AUTH=off` (or `auth: "off"`) is the explicit local opt-out.
  It writes one `auth.disabled` audit event with the host and port, and a server
  built without either a token or the opt-out refuses to start
  (`AUTH_NOT_CONFIGURED`).
- **Scopes**: `*`, `resource:*`, `resource:action`, where a resource is one of
  `fragments`, `ideas`, `gates`, `briefs`, `audit`, `priors`, `calibration`,
  `outcomes`, `retrieval`, `claims`, `jobs` and an action is `read` or `write`.
  `jobs` has no write route, so `jobs:read` and `jobs:*` are accepted and
  `jobs:write` is refused (`READ_ONLY_RESOURCES`); matching is exact-segment and
  there is no implicit prefix match.

Public routes are unchanged: `/healthz`, `/readyz`, `/metrics` and the UI assets
answer without a token. The pack catalogue, the iGEM component assessment and the
plan projection need `ideas:read`.

## Resources

| Resource | Path | Notes |
|---|---|---|
| Fragment | `/v1/fragments` | Capture `POST`, list `GET`; a fragment is read at `/v1/fragments/{id}` |
| Idea | `/v1/ideas` | Develop `POST`, list `GET`; an idea is read at `/v1/ideas/{id}` |
| Constraint state | `/v1/ideas/{id}/constraints` | Read `GET`; answer a question at `POST /v1/ideas/{id}/constraints/answer` |
| Assumption | `/v1/ideas/{id}/assumptions/{assumptionId}/decide` | Confirm or refute (human) |
| Claim | `/v1/ideas/{id}` | Claims come back in the idea view. Attach a source at `POST /v1/ideas/{id}/claims/{claimId}/sources` and re-judge the current sources at `POST /v1/ideas/{id}/claims/{claimId}/verify`; these are the only paths that can produce `verified` |
| Gate | `/v1/ideas/{id}` | Produced by `POST /v1/ideas` and returned in the idea view; decide or waive at `POST /v1/ideas/{id}/gates/{gateId}/decide` |
| Promotion | `/v1/ideas/{id}/promote` | `POST`; the only route that makes an idea viable, and it records the gate evidence, actor and mode |
| Brief | `/v1/ideas/{id}/brief` | Compile `POST`, get `GET` |
| Audit | `/v1/ideas/{id}/audit` | Read-only `GET`: the event log verbatim, and the claims with a derived span hash |
| Outcome | `/v1/ideas/{id}/outcome` | Record `POST` (append-only; a correction names `supersedes`), list `GET` |
| Priors | `/v1/priors` | Read `GET`: pooled priors per vertical question, from realised outcomes |
| Calibration | `/v1/calibration` | Read `GET`: Brier score, bins and Wilson intervals; `?bins=2..20` |
| Idea outcome | `/v1/ideas/{id}/park`, `/kill`, `/revive` | `POST` with a human `principal`; `/park` and `/kill` also require a `reason`. `403 HUMAN_REQUIRED` for a model, `409 IDEA_INVALID_TRANSITION` for an illegal edge; the body is `{id, status}` |
| Retrieval | `/v1/retrieval/search` | Read-only `POST`: does the corpus support a query? |
| Jobs | `/v1/jobs` | Read-only `GET`, newest first, `?status=&limit=&before=`. One job at `/v1/jobs/{id}`. Jobs are not owner-scoped in this revision (#580); there is no create, start or cancel route (#577) |
| Verticals | `/v1/verticals` | Read-only `GET`: the packs this server can develop against |
| Runtime | `/v1/runtime` | Read-only `GET`: the active engine (`template`, `model` or `custom`), the configured model name, whether it is replaying recorded responses and whether the output is scaffolding; never a key or a base URL |
| Plan | `/v1/ideas/{id}/plan` | Read-only `GET`: pack metadata, answers, unanswered prompts and an illustrative iGEM timeline |
| Components | `/v1/verticals/igem/components` | Read-only `POST`: assess a caller-supplied component table (reuse / re-characterise / build) |
| Health | `/healthz`, `/readyz` | Liveness, readiness: `/readyz` reports counts (cached one second) and answers `503 NOT_READY` when the store cannot be read |

Memory is CLI-only today (`latent memory search|connect|import|export|delete`, see
`## CLI`); there is no HTTP memory route.

### Capture a fragment

The `Idempotency-Key` line is the contract: send it again with the same body and
the first response comes back instead of a second fragment.

```http
POST /v1/fragments
Idempotency-Key: 8f2c...

{
  "kind": "text",
  "content": "夜里想到：用土壤菌群做重金属现场检测，但读出还不清楚",
  "privacy": "private"
}
```

`kind` accepts the five values in the fragment schema (`text`, `voice`, `image`,
`link`, `sketch`) and defaults to `text`; `media` (a content-addressed sha256),
`language` and `source` are stored as given. A kind outside the schema is
`400 INVALID_KIND` — refused by name, never downgraded to `text` (#190).

A media capture copies the original to `LATENT_MEDIA_DIR` (default
`data/runtime/media/`) as `<sha256><ext>`; the same bytes twice is one blob, and
`latent memory delete` removes it. When `LATENT_STORE_KEK` is set the file is
sealed under the store's DEK (`v1:` envelope) before it is written, so the
original bytes are not on disk; without a key the deployment is plaintext end to
end. `latent ops media-check [--json]` reports every blob as `sealed`,
`plaintext` or unreadable and exits `1` while the directory is not clean;
`latent ops encrypt-media [--dry-run] [--json]` seals legacy plaintext blobs and
refuses with `ENC_KEY_MISSING` before writing when no key is open. The directory
is runtime data, not a database table — see ADR 0057.

```json
{
  "id": "frg_01h...",
  "captured_at": "2026-11-25T02:10:00Z",
  "kind": "text",
  "content": "夜里想到：用土壤菌群做重金属现场检测，但读出还不清楚",
  "privacy": "private"
}
```

### Develop an idea

```http
POST /v1/ideas
{
  "fragment_id": "frg_01h...",
  "vertical": "igem",
  "variants": 3
}
```

```json
{
  "id": "idea_01h...",
  "version": 1,
  "status": "developed",
  "hypotheses": [
    {
      "id": "hyp_01",
      "variant": "conservative",
      "statement": "Use a soil microbial community as a whole-cell biosensor...",
      "confidence": 0.42,
      "confidence_basis": "B"
    }
  ],
  "assumptions": [
    {
      "id": "asm_01",
      "statement": "The readout can be a fluorescence reporter, not an electrochemical one",
      "status": "unconfirmed",
      "risk": "high"
    }
  ],
  "open_questions": [
    {
      "id": "q_01",
      "question": "Does the team have BSL-2 clearance and a plate reader?",
      "expected_information_gain": 0.61
    }
  ]
}
```

`vertical` is optional and defaults to `igem`. It must name a pack from
`GET /v1/verticals`; anything else is `400 UNKNOWN_VERTICAL` before a row is
written. The pack is stored on the idea, and the interview, priors, gates, brief
template and `next_question` all resolve through it from then on.

### Read an idea and its readiness

```http
GET /v1/ideas/{id}
```

The response carries the idea, `claims`, `gates`, the compiled `brief` (or
`null`), the recorded constraint state, the `blocking` variables, the
`next_question`, and a read-only `readiness` projection:

```json
{
  "readiness": {
    "ready": false,
    "blockers": [
      {
        "code": "BLOCKING_CONSTRAINT",
        "message": "What BSL level can the team work at?",
        "target": "margin",
        "ref": "lab.bsl"
      },
      {
        "code": "BLOCKING_GATE",
        "message": "measurable readout is unknown",
        "target": "gates",
        "ref": "gat_01h..."
      }
    ],
    "blocking_questions": [
      { "variable": "lab.bsl", "prompt": "What BSL level can the team work at?" }
    ]
  }
}
```

`readiness` names the reasons `POST /v1/ideas/{id}/brief` would refuse, using the
same predicates as the compiler: blocking constraints, high-risk unconfirmed
assumptions, ledger issues, unsupported or contradicted claims, hard gates that
are `fail`/`unknown`, and a collapsed set of readings. `target` is a presentation
hint (`margin`, `ledger`, `gates`, `exposures`), never a decision.

It projects the recorded rows; it is not the verdict. Compiling re-verifies the
claims, and that refusal is the authority. Nothing in this read writes, changes a
state or decides a gate.

### Read the constraints

```http
GET /v1/ideas/{id}/constraints
```

```json
{
  "constraint": { "version": 1, "vertical": "igem", "variables": {}, "unknowns": ["lab.bsl"], "blocking_unknowns": ["lab.bsl"] },
  "blocking": ["lab.bsl", "lab.readers"],
  "next_question": {
    "id": "q.success.metric",
    "variable": "success.metric",
    "prompt": "Which one number should decide whether the project succeeded?",
    "blocking": true,
    "options": [{ "value": "detection_limit", "label": "Limit of detection" }]
  }
}
```

### List the verticals

```http
GET /v1/verticals
```

```json
{
  "items": [
    {
      "id": "igem",
      "name": "iGEM topic selection",
      "description": "Turn a topic fragment into a season plan…",
      "evidence_scale": ["A: peer-reviewed …", "B: Registry …", "C: sequence only …"],
      "rules": { "version": "igem-2026.1", "checked_at": "2026-12-01" },
      "variables": 33,
      "questions": 13,
      "gates": 7,
      "brief_template": "verticals/igem/brief.md"
    }
  ]
}
```

This route needs a bearer token like every other `/v1` route, and its scope is
`ideas:read`. It exposes pack metadata only, never an idea.

### Read the active engine

```http
GET /v1/runtime
```

```json
{
  "version": "0.3.1",
  "engine": {
    "mode": "template",
    "model": null,
    "replay": false,
    "scaffolding": true
  },
  "auth": { "mode": "token" }
}
```

`mode` is `template` when `LATENT_RECONSTRUCTOR` is unset or `template`, `model`
when it is `model`, and `custom` for an injected reconstructor. `replay` is true
when the model engine is serving recorded responses from `LATENT_MODEL_REPLAY=1`;
that is not a live model call, so `scaffolding` is true for it as well. `scaffolding`
is also true for the template engine: its three readings are deterministic prose
and its confidence values are placeholders, not measurements. The console uses this
to label the readings and to hide the confidence bars instead of presenting them as
evidence. The response never includes the bearer token, the provider key or the
provider base URL.

### Read the plan

```http
GET /v1/ideas/{id}/plan
```

The projection is read-only and pack-aware. It returns the recorded answers, the
prompts still open (with `blocking`), the readiness blockers, the next question,
and — for iGEM — a `timeline` computed from the pack's task template and the
team's `time.summer_weeks` answer. The timeline is marked `"illustrative": true`
because it is a planning baseline, not a forecast for a named project. Reading a
plan writes nothing and does not change the idea version.

### Assess a component table

```http
POST /v1/verticals/igem/components
{
  "components": [
    { "name": "pLac-mRFP", "source": "Registry BBa_...", "grade": "B" },
    { "name": "arsR", "source": "doi:10.…", "grade": "A" }
  ]
}
```

The route runs the same `componentTable` rule the CLI uses: grade `A` reuses an
existing characterisation, `B` re-characterises, `C` builds from sequence. The
response carries `table` (per-row `decision`, `estimated_weeks`,
`estimated_cost_usd`, and totals) and `markdown` for a lab notebook. It stores
nothing and accepts no idea id.

A direction that matches the biosafety screen is refused before reconstruction:

```http
POST /v1/ideas
{ "fragment_id": "frg_01h...", "vertical": "igem" }
```

```json
{
  "error": {
    "code": "BIOSAFETY_BLOCKED",
    "message": "select agent or BSL-3/4 pathogen; a biosafety review is required",
    "details": {
      "category": "select_agent",
      "bsl": 3,
      "reason": "select agent or BSL-3/4 pathogen; a biosafety review is required",
      "policy_version": "2026.1"
    }
  }
}
```

HTTP status `422`. `category` is the matched class (`select_agent`, `toxin`,
`enhancement` or `pathogen`), `bsl` is the BSL level the direction requires,
`reason` is the classifier's fixed sentence, and `policy_version` names the rule
set that refused it. The matching text is not echoed.

### Answer the next question

```http
POST /v1/ideas/{id}/constraints/answer
{
  "variable": "lab.bsl",
  "value": 1,
  "confidence": 1.0
}
```

The response returns the updated state, the remaining blocking variables and the
next question. A string value that matches an option value or label is normalised
to the option's typed value.

### Record an outcome

`POST /v1/ideas/{id}/outcome` takes `decision`, optional `realised_success` and `notes`,
and an `Idempotency-Key` (the request shape is in `openapi/latent.openapi.json`). The id
(`out_…`) is minted server-side, and `decided_at` defaults to the server's clock when
omitted; when sent it must be ISO 8601, or the route answers `400`. The table is append-only:
a correction is a new outcome whose `supersedes` names an earlier one of the same idea, and
`GET` returns the history oldest first. A row without `realised_success` is
stored but never used as evidence, so it moves no prior. A row with
`realised_success` also appends one calibration pair to the owner's durable
ledger: `prediction.id` is the idea id, and its confidence is the first answered
variable in the persisted `ConstraintState.variables` order. The idea's other
answers are not recorded; a missing state or an empty `variables` map appends
nothing. The outcome row, its pair and the stored idempotency answer are one store
transaction: if the append or completion fails, the request returns `500` with
neither row written, and a same-key retry is a fresh attempt that writes one
outcome and one pair. `latent eval calibration` reads that ledger,
while `GET /v1/calibration` still scores every answered variable and is unchanged.

`GET /v1/priors` pools realised outcomes into one prior per vertical question; `source` is
`uniform` under the minimum sample count. `GET /v1/calibration` scores the confidence each
answered variable published against what happened: a Brier score, `bins` buckets
(`?bins=2..20`, default 5) with Wilson 95 % intervals, and the counts it excluded rather
than guessed. Both read the store and change nothing.

### Where gates come from

Gates are not a route of their own: `POST /v1/ideas` answers `claims: result.claims`
and `gates: result.gates` in one body (`apps/server/src/index.ts:1334`).
The idea view `"/v1/ideas/:id"` returns both beside the idea (`apps/server/src/index.ts:1367`).
A gate is decided at `"/v1/ideas/:id/gates/:gateId/decide"` (`apps/server/src/index.ts:1531`).
There is no gate re-run route: a re-run is a new `POST /v1/ideas`.

### Decide a gate

```http
POST /v1/ideas/{id}/gates/{gate_id}/decide
{
  "status": "pass",
  "reason": "Pilot showed a 6× dynamic range"
}
```

```http
POST /v1/ideas/{id}/gates/{gate_id}/decide
{
  "status": "waive",
  "reason": "Out of scope for this pilot",
  "approval_id": "evt_01h..."
}
```

The principal is the bearer token's (`#630`). The body may restate it: a
well-formed body that names another principal is `403 PRINCIPAL_MISMATCH` and a
malformed one is `400 INVALID_PRINCIPAL`. With `auth: "off"` there is no token,
so the deployment's principal, resolved once (`LATENT_PRINCIPAL_KIND`), is used
when the body names none; a body that does name one is parsed and used. A token
request cannot become `human` by naming itself so (#166): the engine still
refuses a non-human principal that tries to pass or waive a hard gate. The
claim source attach and re-judge routes follow the same body-principal rule; they
record no actor, so the check is the request's identity rule and nothing more.
A hard gate can only be passed by a human and any gate can only be waived by a
human; a non-human principal gets `403 HUMAN_REQUIRED`. A soft gate
(`hard: false`) may be passed by an agent, recorded with `decided_by: "model"`.
A waiver needs both a non-empty `reason` and a human `approval_id`; missing
either is `400 APPROVAL_REQUIRED`. A `reason` that is not a string (a number,
boolean, array or object) is `400 INVALID_REASON` on every status, refused before
the gate is touched (#551); an empty one on a waiver is still `APPROVAL_REQUIRED`. The `gate.decided` event carries
`principal_id`, `principal_kind`, `approval_id`, `gate_id`, `status` and
`reason`; see ADR 0064.

### Promote an idea

`viable` has one entry point. The route records which gates the decision rests
on, who took it, and whether it rested on gate decisions or a waiver.

```http
POST /v1/ideas/{id}/promote
{ "mode": "gates" }
```

A blocking gate — `fail`, or still `unknown` — is refused with `422` and the rule's
own code; the message names the gates:

```json
{
  "error": {
    "code": "NOT_PROMOTABLE",
    "message": "Blocking gates: gate_abc123, gate_def456"
  }
}
```

`mode: "waiver"` records a human decision instead of a gate decision, and needs a
reason: a non-human actor answers `422 HUMAN_REQUIRED`, and a blank or non-string
reason answers `422 REASON_REQUIRED`. A waiver does not clear a blocking gate;
that is what `POST /v1/ideas/{id}/gates/{gateId}/decide` with `waive` is for,
which has required a human and a reason since before this route existed. `mode`
must be `gates` or `waiver` (`400 INVALID_PROMOTION_MODE`); another mode is a
request error, refused before any state is read.

The actor is the **authenticated principal**, never a request-controlled field:
the kind is the calling token's principal, or the deployment principal when auth
is off, and the recorded `actor.id` is that principal's id. A body may restate
`actor.kind` only when it matches (`400 ACTOR_KIND_MISMATCH` otherwise), so a
`service` or `agent` token cannot label its own waiver `human` and take an idea to
`viable`. The route requires `ideas:write`, the same scope as editing an idea's
text, while deciding a gate requires `gates:write`; promoting records that the
gates a person already decided are not blocking, so the scope follows the record
it writes, not the evidence it reads.

Rule refusals (`PromotionError`: `NOT_PROMOTABLE`, `HUMAN_REQUIRED`,
`REASON_REQUIRED`) answer `422` and are checked before the state machine. An
illegal move is still a conflict, not a rule refusal: an idea whose high-risk
assumptions are undecided answers `409 BLOCKING_ASSUMPTIONS`, the same answer
`POST /v1/ideas/{id}/brief` gives, and an idea whose status cannot reach `viable`
answers `409 ILLEGAL_TRANSITION`. `400` is reserved for a malformed request
(`INVALID_PROMOTION_MODE`, `ACTOR_KIND_MISMATCH`). The CLI prints the rule code on
the first stderr line and exits `3`.

The root schema condition that requires `promotion` on a viable row is not part of
this slice (`#158-c`); until it lands, the schema still accepts a bare viable row
written around this route.

### Compile a brief

The idea view's `readiness.blockers` names the same refusals before the call. It
is a projection of the recorded rows, not a passed check.

```http
POST /v1/ideas/{id}/brief
{ "format": "markdown" }
```

If a blocking constraint is unanswered, the route returns `409`:

```json
{
  "error": {
    "code": "BLOCKING_CONSTRAINTS",
    "message": "Answer the blocking constraints first.",
    "details": ["lab.bsl", "lab.readers"]
  }
}
```

The compiler refuses to write if any of the four validators fails:

```json
{
  "error": {
    "code": "BRIEF_VALIDATION_FAILED",
    "message": "1 unsupported claim, 1 numeric mismatch",
    "details": { "claims": ["clm_01h..."], "checks": ["citation", "numeric"] }
  }
}
```

With an existence provider supplied to `buildServer` (or the CLI's test-only `--existence-fixture`), the `existence` validator reports `pass` or `fail` instead of `skipped`; no provider is supplied by default (#782).

### Read the audit view

```http
GET /v1/ideas/{id}/audit
```

The answer is what the store already recorded, not a summary: `transitions`
carries every event row for the idea (`id`, `at`, `type`, `data` — `data` is
returned verbatim, so a recorded reason stays readable), and `claims` carries
each claim's `verifier`, `verified_at` and per-source `span_sha256`. The span
hash is derived from the stored `span` at read time; it is not persisted.

```json
{
  "idea_id": "idea_01h...",
  "transitions": [
    { "id": "evt_01h...", "at": "2026-01-02T00:00:00Z", "type": "gate.decided",
      "data": { "gate_id": "gat_01h...", "status": "pass", "decided_by": "human" } }
  ],
  "claims": [
    { "id": "clm_01h...", "status": "verified", "verifier": "deterministic-span-v1",
      "verified_at": "2026-01-03T10:00:00Z",
      "sources": [{ "kind": "paper", "url": "https://example.org/x", "span_sha256": "9f2c..." }] }
  ]
}
```

An unknown idea answers `404 NOT_FOUND`.

### Suggestions

`POST /v1/ideas/{id}/suggestions` and its `GET` list take the parent idea;
`POST /v1/suggestions/{id}/decide` and `/edit` take a suggestion. A suggestion is
a child of an idea, so all four routes resolve the parent idea under the
deployment owner's `principal.ownerId` before touching the suggestion state
machine. An unknown idea, or an idea owned by another workspace, answers
`404 {"error":{"code":"NOT_FOUND",...}}` and writes no suggestion, decision, edit
or audit event. `decide` and `edit` also load the suggestion's `idea_id` and
require that parent idea to be owned; a missing or foreign parent gets the same
`404 NOT_FOUND`, with no `SuggestionBook` call and no persistence. An unknown
suggestion id keeps the existing `404 SUGGESTION_NOT_FOUND`. The decide/edit body
may restate the bearer token's principal; a well-formed body naming another
principal is `403 PRINCIPAL_MISMATCH` (#581). The CLI `latent suggestions decide`
applies the same parent-idea ownership check, exits `2` with `NOT_FOUND` (the
documented `NOT_FOUND` exit), and writes nothing.

### Search retrieval evidence

```http
POST /v1/retrieval/search
{ "query": "arsenic biosensor", "minScore": 0.2 }
```

`minScore` is optional; the process default (`LATENT_RETRIEVAL_MIN_SCORE`, else
`0.15`) applies when it is absent. The answer is the retrieval library's own
classification, so the field names are the ones `searchEvidence()` returns:

```json
{
  "hits": [{ "id": "fragment:frg_…", "score": 0.82, "title": "…", "url": "latent://fragment/frg_…" }],
  "weak": [],
  "no_match": false,
  "evidence_sufficiency": "sufficient",
  "corpus_truncated": false
}
```

The corpus is the server's own store — the fragments and the claims attached to
their ideas — indexed in process; a persistent index is still #171. The index
reads the newest 200 fragments, so `corpus_truncated: true` means a `none` on
this answer is "not in those 200", never "not in the store". An empty index is
not cached: a fragment captured after an empty search is found by the next one.
An empty corpus, or a query it says nothing about, answers `200` with
`evidence_sufficiency: "none"` and no hits: "no evidence" is an answer, not an
error.

Refusals are `400` with a stable code:

| code | when |
|---|---|
| `INVALID_QUERY` | `query` is missing, not a string, or blank |
| `INVALID_MIN_SCORE` | `minScore` is not a number in `[0, 1]`; it is refused, never clamped |

## CLI

Shipped in `v0.2 alpha` (this list is checked against `apps/cli/src/index.ts`; the
`## Claim audit` table below carries a line for the commands whose behaviour is a
claim worth checking):

```
latent capture <text> [--kind text|voice|image|link|sketch] [--media <path>] [--language <tag>] [--privacy private|team|public] [--source <src>] [--json]
latent develop <fragment-id> [--vertical <id>] [--bsl <1-4>] [--json]
latent ask <idea-id>                        # highest-information-gain question
latent interview <idea-id> [--json]         # ask every remaining question in one sitting
latent answer <idea-id> <variable> <value>  # answer a blocking constraint
latent constraints <idea-id> [--json]       # state, blocking set, next question
latent confirm <idea-id> <assumption-id> | --all [--refute]
latent decide <idea-id> <gate-id>|--all <pass|fail|unknown|waive> [--reason "..."] [--approval-id <id>]
                                            # a waive needs both --reason and --approval-id (#166)
latent promote <idea-id> [--mode gates|waiver] [--reason "..."]   # the only path to viable; refuses a blocking gate
latent brief <idea-id> [--format md|json|html] [--existence-fixture offline|JSON]   # always verifies; the fixture flag is test-only
latent brief undo <idea-id> [--to <version>]     # appends an earlier version; --to <current> is refused
latent spec <idea-id> [--format md|json]
latent followup add <idea-id> --due <iso> --note <text> [--json]   # a note that surfaces when due; the current principal's idea only; a bare --due date is UTC midnight
latent followup list [--now <iso>] [--json]   # the current principal's follow-ups whose due date has passed, oldest first
latent report decisions [--json]   # total/parked/killed/briefed and the decided share, 3 decimals
latent park <idea-id> --reason "..." [--json]   # a human parks an idea; revive returns it to where it was
latent kill <idea-id> --reason "..." [--json]   # a human kills an idea; terminal
latent revive <idea-id> [--json]                # only a parked idea can be revived
latent incubate <idea-id> [--yes] [--json]       # starts incubation; --yes skips the confirmation prompt
latent taste show [--json]                   # learned preferences: feature, weight, sample count
latent ledger export <idea-id> [--format jsonl|md] [--json]
latent claim add-source <idea-id> <claim-id> --kind <paper|registry|wiki|dataset|web|expert|experiment> --url <url> --span <text> [--title <t>] [--content-file <path>] [--snapshot-hash <sha256>] [--accessed-at <iso>] [--json]
latent claim verify <idea-id> <claim-id> [--json]
latent source fetch <idea-id> <claim-id> --query <text> [--adapter fixture|crossref] [--cutoff <iso>] [--limit N] [--fixtures <dir>] [--mailto <email>] [--json]
                                            # fetch a source, store its snapshot and attach the supporting span
latent ops slo [--url <base-url>] [--json]   # reads /metrics; a dead endpoint is UNREACHABLE
latent ops restore-drill --db <path> --backup <path> [--json]   # proves a backup restores under this key and schema
latent search <query...> [--min-score 0..1] [--json]   # floor is a plain decimal; `no evidence` is an answer
latent digest [--json]              # unresolved ideas, most urgent first
latent list [fragments|ideas] [--limit N] [--json]   # newest first, default 20
latent job list [--status <status>] [--limit N] [--json]   # local job queue, newest first, default 20
latent status <idea-id> [--json]    # status, open assumptions, blocking gates, spend
latent export <idea-id> [--format md|json|html] [-o file] [--out <dir>]   # the brief/spec package, or a directory package
latent verify <idea-id> [--json]    # re-check the ledger; unsupported or contradicted exits 3
latent redteam <idea-id> [--json]   # propose risks, falsifiers and counterexamples; it cannot accept them
latent suggestions <idea-id> [--json]          # proposals for an idea
latent suggestions decide <suggestion-id> <accepted|rejected|withdrawn> [--json]   # the human decision
latent show <id>
latent eval validate <fixture.json>
latent eval replay <fixture.json> [--format md|json]       # one case
latent eval replay --cases <dir> [--out <report.json>] [--format md|json]  # whole suite; `--out` is suite-only
latent eval calibration [--format json|md]   # confidence vs outcomes from stored calibration pairs, first decision per prediction
latent eval reconstruction [--days 7] [--json]   # accept/keep rates over what was shown; low sample is disclosed
latent eval resurfacing [--json]   # weekly resurfacing per owner; sample size and zero-accepted weeks are disclosed
latent resurface <accept|ignore> <idea-id> [--window YYYY-Www] [--json]   # one human decision; the window defaults to the UTC ISO week of LATENT_NOW
latent eval panel export --suite <dir> --out <dir> [--seed <n>] [--run-id <id>]
latent eval panel score --run <run.json> --scores <sheet.jsonl> [--format md|json]
latent variant accept|edit|keep|delete <idea-id> <variant> [--diff-size N]   # one decision, one event
latent novelty check <candidate.json> [--prior <file>] [--blast <tabular>] [--format md|json]
latent memory search <query> [--owner <id>]
latent memory connect <from-id> <to-id> [--depth N]
latent memory export [--owner <id>]
latent memory import <file> [--owner <id>]
latent memory delete <fragment-id> [--mark]
latent token list [--owner <id>] [--json]   # token ids, owner, kind and timestamps; never the secret
latent token revoke <id> [--owner <id>] [--json]   # retire one token by id; other tokens keep working
latent help
```

`latent interview` walks the same questions as `latent ask`, in gain order, and
persists each answer as it is typed, so an interrupt or a `q` keeps what was
already given. The prompt shows the position (`[2/5]`) and the kind's input hint;
`boolean` takes `y`/`n`, `number` a finite value inside the question's `min`/`max`,
`multi` a comma-separated list, `single` an option value or label. A refused
answer prints why and re-asks the same question without advancing. With no
questions left it prints `interview complete: 0 questions remaining` and exits
`0`; outside a TTY an open interview refuses with `NEEDS_TTY`, because a prompt
nobody can answer is not a success.

A command not on that list is not shipped; see `## Planned` for the ones that are
still design.

Global flags are accepted before or after the command: `--json` selects the
machine-readable form, `-h` and `--help` print this list, and `--` ends flag
parsing, so everything after it is text (`latent capture -- --json` stores the
literal `--json`). A flag the command does not declare is refused with
`unknown flag: --x` instead of being swallowed; the declared set per command is
the `COMMAND_FLAGS` table in `apps/cli/src/index.ts`.

`latent digest` is the resurfacing list: the unresolved ideas, most urgent first,
each with the factors its score came from. Two environment variables shape it.
`LATENT_NOW` (ISO 8601) replaces the system clock, and the instant it supplies is
the same one passed to `rankResurfacing()` and written to `generated_at`, so the
arithmetic can be reproduced; without it the system clock is read once. An
unparseable `LATENT_NOW` is a `USAGE` refusal, exit `1`.
`LATENT_DIGEST_FREQUENCY` is `off`, `daily` (the default) or `weekly`. `off`
answers `data.items: []` with exit `0` and keeps `generated_at` — switching a
reminder off is the user's choice, not an error — while any other value is
refused as `INVALID_FREQUENCY`, exit `1`. The frequency decides what one
invocation prints, not when it runs: scheduling and delivery are out of scope
(#199).

`latent eval resurfacing [--json]` reports the `#714` resurfacing log for the
current owner and the UTC ISO week of `LATENT_NOW`; it does not write. The
report has per-owner `shown`, `accepted`, `ignored`, `accept_rate` and
`sample_size`, plus the aggregate and `active_users`; an undecided showing stays
in the sample and a zero-accepted week is printed as zero. The command is
read-only, deterministic with an injected clock, and has no network path.
`assertNoSilentResurfacingEdits` is the accompanying guard; the weekly-digest
acceptance test wraps the real digest with it and proves it fails when a digest
edits an idea. The full metric and event definitions are in
[docs/eval/resurfacing.md](eval/resurfacing.md).

`latent resurface <accept|ignore> <idea-id> [--window YYYY-Www] [--json]` is the
write side for that log (#764). It calls the application's existing
`recordResurfacingDecision`; the CLI does not add a second writer or a second
one-decision rule. Without `--window` the window is the UTC ISO week of
`LATENT_NOW`, or the system clock read once; `--window` overrides it, and an
empty or whitespace-only window is `INVALID_DIGEST_WINDOW`, exit `1`. At most one
decision is appended per `(window, idea)`: a repeated same decision returns the
existing event, while a conflicting second decision is
`RESURFACE_ALREADY_DECIDED`, exit `1`, and writes no event. An unknown idea is
`NOT_FOUND`, exit `2` — the CLI's global not-found mapping, not a
resurface-only exception. Without `--json` the command prints one line naming
the decision and the window; with `--json` it returns `event_id`, `type`,
`stable_id`, `idea_id` and `digest_window` in the normal envelope. It never
writes `resurface.shown`, never prompts, and never auto-accepts.

Exit codes:

| Code | Meaning | Codes that produce it |
|---|---|---|
| `0` | Success | — |
| `1` | Validation error: a bad invocation, an unreadable case, an invalid candidate or prior file, a refused direction, a missing or non-empty export directory, an unknown digest frequency (`INVALID_FREQUENCY`), an unknown job status (`INVALID_STATUS`), an invalid resurfacing window (`INVALID_DIGEST_WINDOW`), a conflicting resurfacing decision (`RESURFACE_ALREADY_DECIDED`), an unknown vertical (`UNKNOWN_VERTICAL`), an `ops slo` metrics endpoint that did not answer (`UNREACHABLE`), an `ops encrypt-media` run without a store key (`ENC_KEY_MISSING`) — or an unexpected fault (`INTERNAL`) | `USAGE`, `UNKNOWN_FLAG`, `UNKNOWN_COMMAND`, `UNKNOWN_VERTICAL`, `INVALID_JSON`, `INVALID_ANSWER`, `INVALID_REPLAY_CASE`, `INVALID_LABELS`, `INVALID_FREQUENCY`, `INVALID_STATUS`, `INVALID_DIGEST_WINDOW`, `RESURFACE_ALREADY_DECIDED`, `NEEDS_TTY`, `INVALID_CANDIDATE`, `INVALID_PRIOR`, `FRAGMENT_IN_USE`, `UNREACHABLE`, `INTERNAL`, `TRANSCRIBER_UNAVAILABLE`, `MEDIA_UNREADABLE`, `ENC_KEY_MISSING`, `INVALID_PRIVACY`, `INVALID_MEMORY_EXPORT`, `MEMORY_IMPORT_OWNER_MISMATCH`, `OUT_DIR_MISSING`, `OUT_DIR_NOT_EMPTY` |
| `2` | Not found | `NOT_FOUND` |
| `3` | Blocked: a hard gate is `fail` or `unknown`, a non-human gate decision, a waiver missing its evidence, a blocking constraint, a brief/spec that does not compile, a biosafety refusal (#167), a promotion rule refusal (`promote`), or an idea whose variants collapse | `GATE_BLOCKED`, `CONSTRAINT_BLOCKED`, `BRIEF_BLOCKED`, `SPEC_BLOCKED`, `BIOSAFETY_BLOCKED`, `HUMAN_REQUIRED`, `APPROVAL_REQUIRED`, `DIVERSITY_BLOCKED` |
| `4` | Auth error — not produced today; a CLI auth failure surfaces as `1` | — |
| `5` | Provider or runtime error — not produced today; a provider failure surfaces as `1` | — |

`0`, `1`, `2` and `3` are reachable. `4` and `5` have no code path: an auth or
provider failure surfaces today as `1`, and the rows say so instead of listing a
promise as if it shipped. `INTERNAL` is the fallback for an unexpected throw, not
a usage error: it is reachable only when a command failed for a reason its own
error types do not name, and the message carries that fault rather than accusing
the command line.

The code → exit mapping lives in one table in `apps/cli/src/index.ts`
(`EXIT_BY_CODE`), and a command cannot invent an exit number. Only part of that
table is pinned by a test: `apps/cli/test/cli.test.ts` asserts exit `1` for
`USAGE`, `UNKNOWN_FLAG`, `UNKNOWN_COMMAND`, `UNKNOWN_VERTICAL`, `INVALID_REPLAY_CASE`,
`FRAGMENT_IN_USE` and `UNREACHABLE` exit `1`; `NOT_FOUND` exits `2`; and
`BIOSAFETY_BLOCKED`, `HUMAN_REQUIRED`, `APPROVAL_REQUIRED`, `CONSTRAINT_BLOCKED`,
`SPEC_BLOCKED` and `DIVERSITY_BLOCKED` exit `3`; `MODEL_UNAVAILABLE` is pinned at
exit `1` by `apps/cli/test/redteam.test.ts`; `apps/cli/test/resurfacing-eval.test.ts`
pins `INVALID_DIGEST_WINDOW` and `RESURFACE_ALREADY_DECIDED` at exit `1`, and its
resurface unknown-idea probe pins the global `NOT_FOUND` map at exit `2`.
`apps/cli/test/capture-kinds.test.ts` pins `TRANSCRIBER_UNAVAILABLE`,
`MEDIA_UNREADABLE` and `INVALID_PRIVACY` at exit `1`;
`apps/cli/test/media-encryption.test.ts` pins `ENC_KEY_MISSING` at exit `1`, and
`apps/cli/test/cli.test.ts` pins `INVALID_MEMORY_EXPORT` and
`MEMORY_IMPORT_OWNER_MISMATCH` at exit `1`; its `memory import` probe also
pins `INVALID_JSON`, and
`apps/cli/test/diversity-brief.test.ts` pins `DIVERSITY_BLOCKED` at exit `3` with
`details.diversity_code`, `details.score` and `details.floor`.
`apps/cli/test/job-list.test.ts` pins `INVALID_STATUS` at exit `1` and names all
six legal job statuses. `INVALID_ANSWER`, `INTERNAL`, `GATE_BLOCKED` and `BRIEF_BLOCKED`
are not driven by any test, so those rows rest on a read of `failureOf` and
`EXIT_BY_CODE` rather than on a check: an edit that flipped one would keep
`pnpm check` green. `2` is produced by
`CliError(…, "NOT_FOUND")` rather than a literal `process.exit(2)`, so a `grep`
for exit literals is not the contract — the mapping and the tests are.

### `--json` contract

`--json` is accepted before or after the command (`-h` is `--help`, and `--`
ends flag parsing: everything after it is text). It selects one shape for
success and one for failure; a command that emits a *document* prints that
document instead, unwrapped.

Success:

```console
$ latent capture "soil biosensor" --json
{"ok":true,"command":"capture","data":{"id":"frg_…","status":"captured"}}
```

Failure: stdout is empty, and stderr carries the envelope (with `--json`) or the
same code as one plain line (without it):

```console
$ latent show idea_nope --json
{"ok":false,"command":"show","error":{"code":"NOT_FOUND","message":"idea not found: idea_nope"}}
$ latent show idea_nope
NOT_FOUND: idea not found: idea_nope
```

`error` always has `code` and `message`, and `details` when there is something
structured to report (the issues of an invalid replay case, the blocking
variables of a constraint refusal, the `category`/`bsl` of a biosafety refusal,
the `orphanedIdeas` of a refused fragment delete).

| Command | `--json` output | Document form / notes |
|---|---|---|
| `latent capture <text> --json` | `data: {id, status}` | — |
| `latent develop <fragment-id> --json` | `data: {id, status, vertical, hypotheses, assumptions, questions, blocking, first_question, gates}`, `--vertical <id>` picks a pack and `--bsl <1-4>` sets the team level | `--vertical` outside the registry is `UNKNOWN_VERTICAL` |
| `latent followup add <idea-id> --due <iso> --note <text> --json` | `data: {id, idea_id, due_at, note, recorded_at}` | the same note for the same idea and due date is one row; a second call returns it. A bare `--due` date is UTC midnight. The idea must belong to the current principal; a missing or foreign idea is `NOT_FOUND` |
| `latent followup list [--now <iso>] --json` | `data: [{id, idea_id, due_at, note, recorded_at}]` | only the current principal's due rows, oldest due first; `--now` is the clock, so the boundary is exact |
| `latent park <idea-id> --reason "…" --json` | `data: {id, status}` | a human decision; one `idea.parked` audit event with the reason |
| `latent kill <idea-id> --reason "…" --json` | `data: {id, status}` | terminal: a later park is `IDEA_INVALID_TRANSITION`, exit `1` |
| `latent incubate <idea-id> [--yes] --json` | `data: {idea_id, job_id, ref}` | `--yes` is the non-TTY confirmation; without it a prompt without a TTY is refused |
| `latent revive <idea-id> --json` | `data: {id, status}` | returns to the last `idea.parked` event's `from`; a non-parked idea refuses |
| `latent taste show --json` | `data: {enabled, samples, features}` | a pure read of the stored keep/edit/delete signals; `LATENT_TASTE=off` reports `enabled: false` |
| `latent report decisions --json` | `data: {total, parked, killed, briefed, decided_share}` | `decided_share = (parked+killed)/total` to three decimals; an empty store is `0`, not `NaN` |
| `latent confirm <idea-id> --all [--refute] --json` | `data: {id, assumptions}` | a human decision; the audit event records it |
| `latent decide <idea-id> --all <status> --json` | `data: {id, gates}`, `--reason "…"`, `--approval-id <id>` | a human decision; `decided_by` is `human` for a human principal, and a `waive` without both `--reason` and `--approval-id` is `APPROVAL_REQUIRED`, exit `3` (#166) |
| `latent promote <idea-id> [--mode gates\|waiver] [--reason "…"] --json` | `data: {id, status, promotion: {actor, at, gate_ids, mode, reason}}` | the only path to `viable`; a blocking gate is `NOT_PROMOTABLE`, exit `3`, and a `waiver` needs a human actor and a reason (`HUMAN_REQUIRED` / `REASON_REQUIRED`) |
| `latent ask <idea-id> --json` | `data: {idea_id, ready, blocking, question, priors}`; `priors` is one `QuestionPrior` per vertical question (`id`, `variable`, `sample_count`, `source`, `options[].{value,label,prior,samples}`) | the prior is outcome-backed and global across ideas; an idea without a realised outcome is not evidence, and below five samples it stays uniform (`#28`) |
| `latent answer <idea-id> <variable> <value> --json` | `data: {idea_id, variable, value, blocking, next_question}` | — |
| `latent interview <idea-id> --json` | `data: {idea_id, remaining, complete}` after the loop, where `remaining` is the number of questions that can still be asked — `0` when `complete` is `true`, including an interview the loop finished in this run | the prompts and progress lines go to stderr so stdout is one document; an open interview without a TTY is `NEEDS_TTY`, exit `1`, empty stdout |
| `latent constraints <idea-id> --json` | `data: {idea_id, state, blocking, next_question}` | — |
| `latent brief <idea-id> --json` | `data` is the compiled brief | `--format md|json|html` prints that document instead |
| `latent spec <idea-id> --json` | `data` is the compiled spec | `--format md|json` prints that document instead |
| `latent ledger export <idea-id> --json` | `data: {claims}` | JSONL is still the default, `--format md` a table |
| `latent claim add-source <idea-id> <claim-id> --kind <kind> --url <url> --span <text> --json` | `data: {claim, source, verification, promotion, snapshot_basis}` | the only path that can make a claim `verified`: a supporting span plus a snapshot hash promotes; a vetoing span demotes to `contradicted`; a grade-C claim stays `unchanged` with `C_CANNOT_BE_VERIFIED`; `--content-file` supplies the full text whose sha256 becomes the snapshot, otherwise the span is hashed and `snapshot_basis` says which |
| `latent claim verify <idea-id> <claim-id> --json` | `data: {claim, verification, promotion}` | re-judges the sources the claim already holds; a claim that was `verified` and no longer has support is demoted to `unsupported`; a verdict that changes nothing writes no event |
| `latent source fetch <idea-id> <claim-id> --query <text> --json` | `data: {claim_id, status, outcome, reason, source, snapshot_hash, candidates}` | searches the named adapter (`fixture` by default, `crossref` only when named), stores the content-addressed snapshot, then attaches the supporting span through `attachClaimSource`; `--mailto <email>` (or `LATENT_CROSSREF_MAILTO`) is the polite-pool contact the `crossref` adapter sends; `--cutoff <iso>` refuses a source published after it with `SOURCE_AFTER_CUTOFF`, exit `1`, and writes nothing; a source with no supporting span is attached without promoting the claim, and a claim made only of short tokens is first matched verbatim against the sentence — when no sentence carries it the `reason` is `SOURCE_SPAN_UNSUPPORTED`, not `no source span` (#624) |
| `latent search <query...> --json` | `data: {query, hits, weak, no_match, evidence_sufficiency, corpus_truncated}` | without `--json` a `none` answer prints one line, `No evidence found for this query`, exit `0`; a capped index prints `Corpus truncated to the newest 200 fragments; older fragments were not searched.` before the result |
| `latent list <ideas\|fragments> [--limit N] [--json]` | `data: {items}`, newest first (default 20, `--limit` 1..200) | without `--json` one line per item; an empty database prints `no ideas` / `no fragments` and exits `0` |
| `latent job list [--status <status>] [--limit N] --json` | `data: {items}` of complete `Job` rows (`id, kind, key, status, attempts, checkpoint, created_at, updated_at, error, not_before`), newest first (default 20, `--limit` 1..200) | without `--json` one line per job, `id  kind  status  key  attempts  updated_at`, with `error=<first line>` when set; an empty store prints `no jobs` and exits `0`; `--status` is one of `queued`, `running`, `paused`, `done`, `failed`, `cancelled`, and an unknown value is `INVALID_STATUS`, exit `1` |
| `latent status <idea-id> [--json]` | `data: {id, status, title, open_assumptions, assumptions, blocking_gates, blocking_questions, gates, spend: {cost_cny, calls}}` | without `--json` one line: status, open assumptions, blocking gates, spend; `spend` is the recorded model spend for the whole database, because usage rows carry a job id and not an idea id; an unknown id is `NOT_FOUND`, exit `2` |
| `latent verify <idea-id> [--json]` | `data: {idea_id, total, counts: {verified, inferred, unsupported, contradicted, unknown}, changed, verifications}` | re-checks the ledger without compiling a brief; an unsupported or contradicted claim exits `3`, the same refusal `brief` gives; an unknown id is `NOT_FOUND`, exit `2` |
| `latent export <idea-id> [--format md\|json\|html] [--json] [-o file] [--out <dir>]` | JSON: `{idea, claims, gates, brief, brief_error, spec, spec_error}`; `--json` alone puts that package in the envelope, `--format json` prints it as the document; `md`/`html` print the brief; with `--out <dir>`, `--json` reports `{out, files}` | `-o -` (or no `-o`) writes to stdout and `-o file` writes the file with the confirmation on stderr; `md`/`html` without a compilable brief is `NO_BRIEF`, exit `2`, and says to run `latent brief`; a bad format lists the three it accepts; `--out <dir>` names a directory when it exists as one or ends in `/`, must be empty, and writes `manifest.json`, `idea.json`, `claims.json`, `gates.json`, plus `brief.md`/`spec.json` when they compile (a failed write removes every file this call created before rethrowing the original error, leaves no `manifest.json`, and keeps the empty target directory so a retry succeeds); a missing or non-empty target is `OUT_DIR_MISSING`/`OUT_DIR_NOT_EMPTY`, exit `1`, writes nothing, and in human mode prints `wrote <dir>` to stderr |
| `latent show <id> --json` | `data` is the fragment, the brief, or `{idea, claims, gates, brief}` | — |
| `latent eval validate <file> --json` | `data: {id, illustrative, temporal_cutoff}` | an unreadable case is `INVALID_JSON`/`NOT_FOUND` |
| `latent eval replay <file> --json` | `data` is the replay result | `--format md` prints the report |
| `latent eval replay --cases <dir> [--out <path>] [--format md\|json]` | the suite prints `cases:`/`passed:`/`failed:`/`report:` and writes `{generated_at, suite, cases, misses, totals, gate: {available_cases, compared_cases, compared, mean_agreement}}` to `--out` (default `data/runtime/replay-report.json`); the process exits `1` when `totals.failed > 0` | each case carries `case_id`, `passed`, its named `misses[]` and `gate: {available, agreement, compared}`; one invalid case fails the run instead of being skipped and its reason is printed as `code at path: message`; `--format md` prints a `## Misses` section and a gate line; `--format json` (or `--json`) emits the same suite report as an envelope; `--out` without `--cases` is a `USAGE` refusal |
| `latent eval report --suite <dir> --json` | `data: {suite, cases, agreement, wilson: {point, low, high}, disagreements: [{case_id, misses}], illustrative, gate: {available_cases, compared_cases, compared, mean_agreement}}`; `agreement` is `passed / cases`, `gate.mean_agreement` is the unweighted mean of per-case gate agreement, and the Wilson interval is the same one `calibration.ts` computes, at 95% | a suite with no disagreement is `disagreements: []` and exit 0 even when a case failed a judgement (the report is not a gate); `--format md` prints `agreement: … (95% CI …)`, one `### <case>` block per disagreement and the gate line; `--suite` is the only directory flag, so `--cases` is an unknown flag here |
| `latent eval calibration [--format json|md]` | a bare top-level object `{n, excluded_backdated, excluded_unlabelled, brier, bins}`, **not** the `{ok, command, data}` envelope; it reads the owner-scoped `calibration_records` ledger and `n` counts stored prediction/outcome pairs with a first decision, keyed by the prediction id (the `Calibrator` port has no answered-variable field, so one prediction contributes one observation); `excluded_backdated` counts a stored pair whose `recorded_at` is missing or unreadable (the pair carries no separate prediction time, so prediction-before-decision is not compared); `excluded_unlabelled` is `0` here because every stored pair carries a boolean outcome; `brier` is the mean squared error of the published confidence and `bins` is the reliability table | an empty store, or another owner's rows, is `n: 0` and `bins: []`, not an error; a later pair for the same prediction is appended to the ledger but the first decision is still the one scored; the HTTP `/v1/calibration` read is separate and still scores outcomes against answered constraint variables; `--format md` prints the `# Calibration` document (the counts, and `No labelled observation:` on an empty store) and `--format` with any other value is a `USAGE` refusal |
| `latent eval collisions --labels <file> --json` | `data: {labelled, n, recall, false_positive_rate, ci: {recall: [lo, hi], fpr: [lo, hi]}, unchecked_share, misclassified}` | reads the labelled set and the replay cases; a label that names a missing case or prior is `INVALID_LABELS`, exit `1`. `--cases` defaults to `data/replay/fixtures/valid`; `--format md` prints the same numbers and the misclassified table |
| `latent eval reconstruction [--days <n>] --json` | `data: {shown, accepted, kept, edited, deleted, accept_rate, keep_rate, sample_size, low_sample, bias_note, mean_edit_size}`; `shown` is the denominator (`reconstruction.shown` events), `sample_size` equals it, and `low_sample` is `shown < 30` | an empty store is `{shown: 0, low_sample: true}` and exit 0, not an error; `--days` must be a positive whole number or the command is a `USAGE` refusal |
| `latent eval resurfacing --json` | `data: {generated_at, digest_window, users: [{owner_id, digest_window, shown, accepted, ignored, accept_rate, sample_size, active}], active_users, shown, accepted, ignored, accept_rate, sample_size}`; it replays the `#714` resurfacing events for the current owner and the UTC ISO week of `LATENT_NOW`, with `sample_size` equal to unique shown items; it never writes | an empty log is a zero-sample report and exit 0, not an error; an unparseable `LATENT_NOW` is a `USAGE` refusal; the guard against a digest editing an idea is `assertNoSilentResurfacingEdits`, exercised by `apps/cli/test/resurfacing-eval.test.ts` |
| `latent resurface <accept\|ignore> <idea-id> [--window YYYY-Www] --json` | `data: {event_id, type, stable_id, idea_id, digest_window}` | calls `recordResurfacingDecision`; the window defaults to the UTC ISO week of `LATENT_NOW`; a repeated same decision returns the existing event, a conflicting one is `RESURFACE_ALREADY_DECIDED`, exit `1`, and writes no event; an empty or whitespace-only window is `INVALID_DIGEST_WINDOW`, exit `1`; an unknown idea is `NOT_FOUND`, exit `2`; never writes `resurface.shown` and never auto-accepts |
| `latent eval panel <export|score> ... --json` | **export** writes `run.json`, `cards.jsonl` and `cards.md`, and `data` is `{run_id, seed, out, cases, excluded}`; **score** returns `data: {run_id, cases, scored, agreement, wilson: {point, low, high}, disagreements, unscored, arbitrated, unresolved, reviewers}`, where `agreement` is `matching / scored` over cases with two first-pass reviewers | export excludes an illustrative case and records it, refuses an existing `run.json` unless `--force`, and refuses a suite with no eligible case (`INVALID_REPLAY_CASE`); `--seed` is an unsigned 32-bit integer and `--run-id` is 3–64 lowercase letters, digits or hyphens. score refuses a malformed line, a duplicate `(case, reviewer)`, a level/decision mismatch, a missing rationale or COI, an unknown case or a wrong run id as `INVALID_PANEL_SCORE`, exit `1`; a low agreement still exits `0` (a report is a measurement, not a gate) |
| `latent variant <accept|edit|keep|delete> <idea-id> <variant> [--diff-size N] --json` | `data: {idea_id, variant, decision, event_id, event_type}`; exactly one `events` row per call | a variant the idea does not have is `UNKNOWN_VARIANT`; `--diff-size` on anything but `edit` is `DIFF_SIZE_REQUIRES_EDIT` and writes nothing |
| `latent novelty check <candidate.json> [--prior <file>] [--blast <tabular>] --json` | `data` is the collision report (`verdict`, `hits` with `matched`/`blocks`/`evidence`, counts) | `--format md` prints the escaped table; a candidate missing a core axis is `INVALID_CANDIDATE` with `details.issues` |
| `latent memory search <query> [--owner <id>] --json` | `data: {owner_id, hits}` | — |
| `latent memory connect <from-id> <to-id> [--depth N] --json` | `data` is the connection explanation | — |
| `latent memory export [--owner <id>] --json` | `data` is the owner's memory graph | — |
| `latent memory import <file> [--owner <id>] --json` | `data: {owner_id, imported, skipped, conflicts}` | each input edge is classified once against the owner's graph; an invalid export or a `--owner` that differs from the file owner is `INVALID_MEMORY_EXPORT`/`MEMORY_IMPORT_OWNER_MISMATCH`, exit `1`, before any write |
| `latent memory delete <fragment-id> [--mark] --json` | `data: {deleted, orphanedIdeas, media?}`; `media` is `removed <bytes>` when a retained blob was removed | a refusal is `FRAGMENT_IN_USE` with `details.reason`, exit `1`, empty stdout |
| `latent audit retention --json` | `data: {window_days, configured, …}` | — |
| `latent digest [--json]` | `data: {items, generated_at}` | each item is a `rankResurfacing()` recommendation; `off` returns `items: []`, exit `0`, and an unknown frequency is `INVALID_FREQUENCY`, exit `1` |
| `latent redteam <idea-id> [--json]` | `data: {idea_id, created, skipped, findings}` where `created` is the proposed suggestion rows and `skipped` their ids | the deterministic rules need no model or network; every row is `proposed` and the idea/gate/claim rows are untouched. `--model` is `MODEL_UNAVAILABLE`, exit `1`, until a model port is wired |
| `latent suggestions <idea-id> [--json]` | `data: {items}` | read-only; an unknown idea is `NOT_FOUND`, exit `2` |
| `latent suggestions decide <id> <accepted\|rejected\|withdrawn> [--json]` | `data` is the decided suggestion | the local principal is human; an illegal edge is `SUGGESTION_INVALID_TRANSITION` and a non-human accept is `HUMAN_REQUIRED` |
| `latent audit purge --dry-run --json` | `data` is the purge summary | a purge without `--yes` is `USAGE`, exit `1` |
| `latent token list [--owner <id>] --json` | `data: {owner_id, tokens}`, where a token is `{id, principalId, ownerId, kind, createdAt, lastUsedAt, revokedAt}` | never carries the token, its prefix or its verifier; `--owner` narrows the list to one owner |
| `latent token revoke <id> [--owner <id>] --json` | `data: {id, revoked, revoked_at}`; `revoked` is `false` when the row was already revoked | an unknown id, or one outside `--owner`, is `NOT_FOUND`, exit `2`, empty stdout |
| `latent ops slo [--url <base-url>] [--json]` | `data: {window: {scraped_at}, requests, availability, error_rate, p95_ms, cost_cny, targets}` | one envelope with or without `--json`; `availability` and `error_rate` are `null` when nothing was served, `p95_ms` is `null` past the last bucket, and a dead endpoint is `UNREACHABLE`, exit `1`, empty stdout |
| `latent ops restore-drill --db <path> --backup <path> [--json]` | `data: {db, backup, schema_version: {source, restored}, tables, integrity, representative, temporary_removed}` | copies the backup to a temporary directory, opens that copy through the real store, compares every table's row count and `PRAGMA user_version`, reads one idea back, and removes the copy in a `finally`; the source database is never written and the backup file is never opened, so nothing is created beside it. A corrupt file is `BACKUP_INTEGRITY_FAILED`, a newer schema `BACKUP_SCHEMA_TOO_NEW`, a differing restore `BACKUP_RESTORE_MISMATCH`, a wrong key `ENC_KEY_MISMATCH` (all exit `1`), and an absent path `BACKUP_NOT_FOUND` (exit `2`) |
| any command, missing id | — | exit `2`, empty stdout, `NOT_FOUND: idea not found: <id>` / `NOT_FOUND: fragment not found: <id>` on stderr |

The matching tests are `apps/cli/test/cli.test.ts` › *every command answers the
same envelope, and a refusal is one too* (which pins the rows above), ›
*envelope: every command in HELP is covered* (the pin set must equal `HELP`
minus `help`), and › *the `--json` table lists exactly the commands the envelope
test pins (#280)* (this table and the pin set must match in both directions).

### Biosafety refusals

`latent capture` and `latent develop` share one admission gate (#167): a refused
direction never becomes a fragment and never reaches reconstruction. The refusal
exits `3` and names itself machine-readably. With `--json`, stderr carries the
same envelope the API returns in its `422` body:

```console
$ latent capture "Bacillus anthracis spore production" --json
{"error":{"code":"BIOSAFETY_BLOCKED","message":"select agent or BSL-3/4 pathogen; a biosafety review is required","details":{"category":"select_agent","bsl":3,"reason":"select agent or BSL-3/4 pathogen; a biosafety review is required","policy_version":"2026.1"}}}
```

Without `--json` the refusal is one line, `BIOSAFETY_BLOCKED: <category>`. In both
forms the matched term and the fragment text stay off stderr. `LATENT_BIOSAFETY=off`
turns the screen off only for a human principal and writes one
`biosafety.override` event (`principal_id`, `principal_kind`, `reason`,
`policy_version`); a process whose principal kind is `agent` or `service` gets
`HUMAN_REQUIRED`, exit `3`.

## Claim audit

Every row that says `implemented` names the file and line it can be checked at;
`test -f` on that path must succeed. Anything the code does not do is `planned`
with the issue that will do it, or `removed` if this repository will not do it.

| 声明 | 状态 | 证据 |
|---|---|---|
| `latent capture` persists a fragment of any schema kind and prints its id; the test reads the stored row back (`row.kind`) | implemented | `apps/cli/test/capture-kinds.test.ts:56-79` |
| `latent capture --kind voice/--kind image --media <path>` transcribes locally and records the media hash and provenance | implemented | `apps/cli/test/capture-kinds.test.ts` |
| `latent develop` reconstructs hypotheses, assumptions, questions and gates | implemented | `apps/cli/test/cli.test.ts:168-248` (`develop`, `ask`, `confirm`, `decide`) |
| `latent constraints` prints state, blocking set and next question | implemented | `apps/cli/test/cli.test.ts:2436-2438` (`next_question`); `packages/core/test/constraints.test.ts:69-81` (`blocking_unknowns`) |
| `latent interview` asks every remaining question and persists each answer as it is given | implemented | `apps/cli/test/interview.test.ts:351-392` (`runInterview`, `prompts`) |
| `latent brief` refuses to compile while a blocking constraint is unanswered (exit `3`) | implemented | `apps/cli/test/cli.test.ts:901` (`CONSTRAINT_BLOCKED`) |
| `latent brief` on an idea stored before the diversity gate exits `3` with `DIVERSITY_BLOCKED` and `details.diversity_code` | implemented | `apps/cli/test/diversity-brief.test.ts:57` |
| `latent spec` refuses while a gate or assumption blocks (exit `3`) | implemented | `apps/cli/test/cli.test.ts:906` (`SPEC_BLOCKED`) |
| `latent ledger export` emits the claim ledger as JSON Lines | implemented | `apps/cli/test/cli.test.ts:180-185` (`clm_`) |
| `latent source fetch` fetches through one `SourceAdapter`, stores the snapshot and attaches the supporting span | implemented | `packages/core/test/source-acquisition.test.ts`, `packages/adapters/test/crossref-source.test.ts` |
| a source published after `--cutoff` is refused with `SOURCE_AFTER_CUTOFF` and nothing is written | implemented | `packages/core/test/source-acquisition.test.ts` |
| `latent memory search` searches the local memory graph, unscoped by default | implemented | `apps/cli/test/cli.test.ts:373-392` (`LATENT_OWNER_ID`, `hits`) |
| `latent eval validate` validates a replay fixture | implemented | `apps/cli/test/cli.test.ts:114-140` (`INVALID_REPLAY_CASE`) |
| a biosafety refusal is machine-readable with `--json` and `code: "BIOSAFETY_BLOCKED"` | implemented | `apps/cli/test/cli.test.ts:341-356` (`envelope.error.code`) |
| a missing idea or fragment exits `2`, not `1` | implemented | `apps/cli/test/cli.test.ts:1588-1594` (`idea_nope`, `frg_nope`) |
| the local HTTP API serves exactly the routes in the OpenAPI document | implemented | `apps/server/test/openapi.test.ts` |
| the read-only jobs view pages newest-first with a stable cursor and typed refusals | implemented | `apps/server/test/jobs.test.ts` |
| every job read route requires `jobs:read` | implemented | `apps/server/test/jobs.test.ts` |
| `info.version` in the spec equals the package version | implemented | `apps/server/test/openapi.test.ts:147` |
| authentication and token scopes | implemented | `apps/server/test/auth.test.ts` |
| an owner can list tokens and revoke one by id without the secret | implemented | `apps/cli/test/token.test.ts` |
| `HEAD` on a read route requires the same scope and answers like `GET` | implemented | `apps/server/test/auth.test.ts` |
| encryption at rest for store payloads (fragments, ideas, claims, events and idea versions) | implemented | `packages/store/test/encryption.test.ts`; ideas and claims are sealed at `packages/store/src/index.ts:737` (`#encode(idea)`) and `packages/store/src/index.ts:1832` (`#encode(claim)`) |
| encryption at rest for captured media blobs | implemented: sealed under the store DEK when a key is open; `ops media-check` reports plaintext or unreadable blobs and `ops encrypt-media` migrates them | `apps/cli/test/media-encryption.test.ts`; `packages/store/src/index.ts` (`sealBlob`/`openBlob`, #582) |
| provider keys stored in the database | not applicable: keys are read from the environment and written to no table | `packages/store/src/crypto.ts:71` (`loadKek`) |
| owner scoping on every read and write | implemented | `packages/store/test/owner-scoping.test.ts` |
| idempotency keys on the HTTP API | implemented | `apps/server/test/idempotency.test.ts` |
| pagination on the HTTP API | implemented | `apps/server/test/pagination.test.ts` |
| `latent export <idea-id> --out <dir>` | implemented | `apps/cli/test/export-dir.test.ts` |
| `latent job list [--status <status>] [--limit N]` reads the local job queue newest first (default 20) with the six statuses and a `USAGE` refusal for a bad `--limit` | implemented | `apps/cli/test/job-list.test.ts` |
| `latent list`, `latent status`, `latent verify` | implemented | `apps/cli/test/loop.test.ts` |

`docs/security.md` keeps its own control-status column under #156; this table
does not repeat it.

## Planned

Still design, not shipped. Each row names the issue that will land it, so a
reader can tell a missing feature from an undocumented one.

| Command | What it adds | Issue |
|---|---|---|
| `latent` with an auth token | a `--token` flag that forwards the server's bearer token; the server side landed in `#164` | #187 |

## Jobs and callbacks

Incubation and research run as jobs. The queue, retry delay and budget live in
the store (`#184`, `#197`). `GET /v1/jobs` and `GET /v1/jobs/:id` are the
read-only view (`jobs:read`): newest first, with `?status=`, `?limit=` and the
`next_cursor` as `?before=`. There is no create, start or cancel route; the
runner that consumes the queue is #577. The jobs view is not owner-scoped in
this revision: the jobs table has no owner column (#580). The other jobs route is the signed
callback below. The outbound contract an adapter implements is
`docs/runtime.md`.

A runtime adapter calls back after a job reaches a terminal state (#183,
including two-root-key rotation):

```http
POST /v1/jobs/callback
X-Latent-Signature: <hmac>
X-Latent-Kid: v1
X-Latent-Nonce: <one-time>
X-Latent-Timestamp: <iso-8601>

{ "job_id": "job_...", "status": "done", "result": { "connections": [] } }
```

The signature covers the key id, job id, timestamp, nonce and the raw body, so a
callback for another job or a replayed delivery fails verification. The nonce is
spent in `callback_nonces` (`packages/store/src/index.ts:1355`) in the same
transaction as `completeJobOnce`; a replay is `409 CALLBACK_REPLAYED`. The
server accepts only a configured `x-latent-kid`; rotating two root secrets is the
remaining part of #183. The core never writes to a user repository.

## Quotas

- Local install: no per-caller budget; the per-address limit in `## Rate limits`
  still applies. A per-job budget applies with `LATENT_JOB_BUDGET_CNY` and both
  unit prices; no global concurrency cap is implemented — `openJobCount()`
  reports open jobs, nothing refuses on it. #577 owns the runner and the cap.
- Hosted: per-token rate limit, per-user daily budget, and a hard stop with
  `402 QUOTA_EXHAUSTED`.
- A budget overage requires an explicit human action.

## Compatibility

- Additive fields are non-breaking.
- A body `principal` that disagrees with the bearer token is refused (`403
  PRINCIPAL_MISMATCH`) on the write routes; a caller that sends none, or the
  token's own principal, is unchanged. With `auth: "off"` the deployment
  principal remains the fallback when no body principal is sent.
- A removed or renamed field bumps the major version.
- Schema versions are independent of API versions; the `$id` carries the schema
  version.

## Web console assets

The console is one page, `apps/server/public/index.html`, served by the API itself.
There is no build step and no third-party import: `app.js` imports the renderers
relatively, and each file below is listed one by one in `STATIC_ROUTES` — a file
that is not listed 404s.

| Path | File | Type |
|---|---|---|
| `/`, `/ui` | `index.html` | `text/html; charset=utf-8` |
| `/assets/app.js` | `app.js` | `text/javascript; charset=utf-8` |
| `/assets/boot.js` | `boot.js` | `text/javascript; charset=utf-8` |
| `/assets/lib/render.js` | `lib/render.js` | `text/javascript; charset=utf-8` |
| `/assets/lib/i18n.js` | `lib/i18n.js` | `text/javascript; charset=utf-8` |
| `/assets/style.css` | `style.css` | `text/css; charset=utf-8` |
| `/assets/favicon.svg` | `favicon.svg` | `image/svg+xml` |

`lib/render.js` exports `createRenderers(doc)`, which returns `el`, `clear`,
`safeUrl`, `num`, `renderLedger` and `renderBrief`; `createAuditCache()` for the
audit read, and `briefStaleness()` for the warning on a compiled brief that a
later decision made older than the record. The document is a parameter so
`apps/server/test/render.test.ts` can pass a fake one; `lib/render.d.ts` types the
import for `tsc` and is not served.

`lib/i18n.js` holds the English and Chinese chrome dictionaries plus the four
packs' Chinese overlays. It is keyed by pack id, question variable and exact
English gate name, so a translated pack is looked up rather than stored twice.
`boot.js` runs in the head and applies the persisted `latent.lang` and
`latent.theme` before the stylesheet paints; `script-src 'self'` forbids an
inline copy. Generated hypothesis and brief prose is deliberately not translated.

The idea header and the brief tab render `readiness` from the idea view. Each
blocker is a button to its `target`, so the console explains a refusal instead of
waiting for the `409`. The bar widths are keyed on `data-fill`, not a `style`
attribute: the page is served under `style-src 'self'`, which blocks inline
styles.
