# 0096 — Tenancy is a workspace boundary in the store, and hosted storage is one database per workspace until concurrency proves otherwise

- Status: proposed (T2: a PASS at the tip and Owner approval are the gate; implementation is a separate card)
- Date: 2026-12-09
- Decision owner: Latent Product, on the Owner's authority for the v1.0 team boundary
- Context issue: #580

## Context

`v1.0` is a team product (`docs/roadmap.md`): team workspaces, Postgres, a public
API and audit export. The store is not there yet.

- The server resolves exactly one deployment principal from `LATENT_OWNER_ID`
  (`resolvePrincipal`, `packages/core/src/principal.ts`). One process acts as one
  owner, and a second caller cannot be isolated inside it.
- Row-level owner scoping landed in `#165` (ADR `0092`): `fragments`, `ideas`,
  `claims`, `gates`, `briefs`, `constraint_states`, `events`, `snapshots` and
  `outcomes` carry `owner_id`, and every store call takes an owner argument.
- `#164` made the caller a `Principal` and the token a hashed verifier
  (`principals`, `api_tokens`). It did not make the deployment serve more than one
  owner.
- `jobs`, the queue children (`job_budget`, `job_retry`, `dead_letter`,
  `callback_nonces`), `model_usage`, `suggestions`, `idea_followups`,
  `idea_versions`, `brief_versions`, `spec_versions`, `idempotency_keys` and the
  `outbox` have no owner column. Some are scoped only because their route first
  looks up an idea the caller owns; `getJob`, `cancelJob`, `claimNextJob`,
  `getSuggestion`, `listSuggestions`, `recordFollowUp` and `dueFollowUps` are
  addressable without an owner.
- `docs/security.md` records per-caller tenancy as the remaining boundary and says
  a hosted deployment must not ship before `#580` lands.

Writing Postgres or team workspaces before deciding the unit would freeze the
wrong shape in the schema. This record decides the shape. It does not implement
it, and its merge does not by itself permit a hosted deployment.

## Decision

**1. The tenancy unit is the workspace, represented by `owner_id`.**

A workspace is the unit that owns content, jobs, credentials and audit rows. In
`v1.0` one deployment serves exactly one workspace. A principal belongs to one
workspace (`principals.owner_id`); many principals may share a workspace, which
is what makes it a team rather than a per-user account. The prose says
"workspace"; the column stays `owner_id`, because every store method, test and
migration already uses that name and renaming it would be a large diff with no
semantic gain.

`LATENT_OWNER_ID` names the workspace. `Principal.ownerId` is that id. A request
never supplies the owner: it comes from the resolved token, and a CLI run supplies
it from the environment it started with.

**2. The boundary is enforced in the store, checked again at the route, and in
`v1.0` fenced by the file.**

- The store is the primary boundary. A read, list, search or delete takes an owner
  and throws `OWNER_REQUIRED` without one; a row owned by someone else answers
  `null`/empty; a write naming a different owner throws `OWNER_MISMATCH` (ADR
  `0092`, already implemented).
- The route is the second check. It passes `principal.ownerId`, never a body or
  query field, and a route that forgets the argument fails to compile or throws at
  runtime.
- One SQLite file per workspace is the third fence in `v1.0`. A caller that
  escapes the first two checks still has to open another workspace's file.
- Postgres adds row-level security as a fourth backstop (item 4). It is never the
  only check.

**3. Every table is classified, and the unclassified roots close before `v1.0`.**

| Scope | Tables today | What the boundary requires |
|---|---|---|
| **Root, owner column present** | `fragments`, `ideas`, `claims`, `gates`, `briefs`, `constraint_states`, `events`, `edges`, `outcomes`, `snapshots`, `principals` | already `NOT NULL`; every query filters on it. `snapshots` is the documented content-addressed exception (item 6) |
| **Root, owner column missing** | `jobs` | gains `owner_id NOT NULL DEFAULT 'local'`; a job is read, claimed, cancelled, retried and dead-lettered only by its owner |
| **Child, scoped through its parent** | `api_tokens` → `principals`; `idea_versions`, `brief_versions`, `spec_versions`, `suggestions`, `idea_followups` → `ideas`/`briefs`; `model_usage`, `job_budget`, `job_retry`, `dead_letter`, `callback_nonces` → `jobs` | the parent lookup must be owner-scoped in the same statement or an enclosing transaction; a missing row and another owner's row answer the same not-found |
| **Deployment-wide in SQLite** | `keyring`, `outbox` | one keyring row per database; the outbox is delivery bookkeeping read by the dispatcher, not by callers. In Postgres both carry `workspace_id` (item 4) |

The specific store methods that are not owner-scoped today and must close are:
`getJob`, `cancelJob`, `resumeJob`, `claimNextJob`, `runningJobCount`,
`openJobCount`, `listJobsPage` (when it lands), `putSuggestion`, `getSuggestion`,
`listSuggestions`, `recordFollowUp`, `dueFollowUps`, the `model_usage` writes and
reads, and the dead-letter replay lookup. Closing them is the implementation
card, not this record.

**4. Hosted storage is one SQLite database per workspace for the first paid
pilot, and Postgres when a deployment must serve more than one workspace or more
than one writer.**

The trigger is measured, not aspirational: a deployment moves to Postgres when it
must serve two workspaces from one endpoint, or when the single writer's p95 write
latency exceeds 50 ms, or when `SQLITE_BUSY` retries exceed 1% of writes over a
week. Until then SQLite per workspace is the correct shape: it keeps the
single-writer invariant `#160` relies on, makes backup/restore per workspace
(`#206`, `#579`), and gives each workspace its own keyring.

The Postgres adapter is behind the existing `Store` port and must reproduce every
owner argument and refusal. It adds `workspace_id` to **every** table, including
child tables, plus an RLS policy keyed to the connection's workspace setting. A
child table cannot rely on a join in a policy; denormalising the workspace id is
the cost of enforceable isolation. There is no dual-write and no per-request
engine switch: one deployment runs one engine.

**5. Jobs and callbacks carry the workspace, and a cross-workspace lookup is
not-found.**

`jobs` gains `owner_id`; the queue children inherit it through `job_id`. A
callback signs a job id; the verifier must resolve the signing key to a
workspace, check that the job's `owner_id` matches, and only then spend the
nonce. A callback naming another workspace's job answers `JOB_NOT_FOUND`, not
`FORBIDDEN`: existence itself is not disclosed. `GET /v1/jobs` filters by
`principal.ownerId`, and a job id from another workspace answers not-found in the
read route as well.

**6. Idempotency keys become owner-scoped, and snapshots stay content-addressed.**

`idempotency_keys.key` is currently the primary key and the server namespaces it
by route (`scopedKey(key, "POST /v1/fragments")`). Two workspaces can therefore
collide on the same `Idempotency-Key` and one can replay the other's response. The
row gains `owner_id` and the key becomes `(owner_id, key)`; the route namespace
stays.

`snapshots` stays keyed by the sha256 of its content. A snapshot is public source
text, not the owner's secret, and the dedupe it enables is the point (ADR `0092`,
item 3). In `v1.0` the snapshot lives in the workspace's database, so there is no
cross-workspace dedupe; if a shared snapshot service is ever added it serves by
hash and is not gated on `owner_id`. Private media blobs are a different asset and
stay owner-scoped.

**7. Audit export is per workspace, and there is no cross-workspace audit.**

`events` are owner-scoped today and `listEvents(ownerId)` filters on them. An
audit export therefore names one workspace and contains only that workspace's
rows. A cross-workspace or operator-wide export would need a role that does not
exist; it is not built before the first paid pilot. Deleting a workspace means
deleting its database and its backups; there is no soft-delete purgatory in
`v1.0`.

**8. Migration keeps the local database valid, and rollback restores the file.**

An existing single-owner database already has `owner_id = 'local'` on every
scoped row (ADR `0092`). Setting `LATENT_OWNER_ID` changes which owner the
process asks for; it does not rewrite rows. An existing file whose rows say
`local` must therefore be opened as `local`, or its content is not visible: the
workspace id is a data decision, not a label. The job owner column is added by a
new ordered migration with `DEFAULT 'local'` in the guarded style
`#applyOwnerScoping` already uses, so an upgraded file keeps working and a
rewound `user_version` does not re-run a duplicate `ADD COLUMN`.
`schema_version` / `user_version` advance normally.

Rollback is the restore path, not a down-migration: the previous build refuses a
file whose `user_version` is ahead of it (`SchemaVersionError`, `#206`), so a
rollback restores the pre-migration backup `#206` wrote. The added owner columns
are ignored by the old build only after that restore.

**9. What is explicitly not built before the first paid pilot.**

Postgres and RLS; workspace membership, invites or roles; SSO; per-seat billing;
cross-workspace search or snapshot dedupe; an operator-wide audit view; workspace
deletion tooling; and any route that accepts an owner from request input. Those
are the follow-up implementation cards, opened only after this decision is
accepted.

## Table map

Every table created by `packages/store/src/index.ts`, with the scope it has at
`99d18ae` and the action the boundary needs. "Child" means the row is reachable
only through a parent that already has an owner; the SQL must scope on that
parent in the same statement or transaction.

| Table | Owner column now | Scope | Action to close |
|---|---|---|---|
| `fragments` | yes (`#165`) | root | none |
| `ideas` | yes | root | none |
| `claims` | yes | root/child of `ideas` | none |
| `gates` | yes | root/child of `ideas` | none |
| `briefs` | yes | root/child of `ideas` | none |
| `constraint_states` | yes | root/child of `ideas` | none |
| `events` | yes | root (audit) | none |
| `edges` | yes (native) | root (memory) | none |
| `outcomes` | yes | root/child of `ideas` | none |
| `snapshots` | yes | shared by hash (item 6) | keep `getSnapshot(hash)`; do not gate on owner |
| `principals` | yes (native) | root (identity) | none |
| `jobs` | **no** | root | add `owner_id NOT NULL DEFAULT 'local'`; every read, claim, cancel, retry and dead-letter call takes it |
| `api_tokens` | no | child of `principals` | join `principals.owner_id` in the token lookup |
| `model_usage` | no | child of `jobs` | join `jobs.owner_id`; spend is attributed to a workspace |
| `job_budget` | no | child of `jobs` | join `jobs.owner_id` |
| `job_retry` | no | child of `jobs` | join `jobs.owner_id` |
| `dead_letter` | no | child of `jobs` | join `jobs.owner_id`; replay takes an owner |
| `callback_nonces` | no | child of `jobs` | check the job's owner before spending the nonce |
| `suggestions` | no | child of `ideas` | `putSuggestion`, `getSuggestion` and `listSuggestions` join `ideas.owner_id` |
| `idea_followups` | no | child of `ideas` | `recordFollowUp` and `dueFollowUps` join `ideas.owner_id` |
| `idea_versions` | no | child of `ideas` | already read through an owner-scoped idea; keep it that way |
| `brief_versions` | no | child of `briefs`/`ideas` | join the parent on `owner_id` |
| `spec_versions` | no | child of `ideas` | join the parent on `owner_id` |
| `idempotency_keys` | no | root (request bookkeeping) | add `owner_id`; primary key `(owner_id, key)` |
| `outbox` | no | deployment-wide delivery in SQLite | no owner in SQLite; the dispatcher reads it, callers never do. Postgres adds `workspace_id` |
| `keyring` | no | deployment-wide key material in SQLite | one row per database; a Postgres workspace gets its own key row |

## Alternatives

- **One database, one owner column, application checks only.** Rejected: a single
  missed `WHERE owner_id = ?` is a cross-tenant read, SQLite has no RLS to catch
  it, and the backup still contains every tenant. One-file-per-workspace makes the
  same mistake fail at a second fence.
- **One database per principal.** Rejected: it makes the tenancy unit the person,
  so two teammates cannot read the same idea without copying it. The unit that
  shares work is the workspace.
- **Postgres now, before the pilot.** Rejected: it freezes a schema and an
  operational story before a single team has used the product, and it gives up the
  single-writer guarantee `#160`/`#197` depend on without a measurement that says
  it is needed.
- **`workspace_id` on every table now, even on SQLite.** Rejected for `v1.0`:
  child rows are already reachable only through an owner-scoped parent, and the
  duplicate column adds write cost and a second thing to keep consistent. It is
  accepted for Postgres, where a policy cannot join.
- **Trust the route and leave the store ownerless for jobs.** Rejected: the CLI,
  the runner and the tests call the store directly; a route-only rule is not a
  boundary.

## Consequences

- The implementation diff is not small: `jobs` and its five children, two
  suggestion/follow-up readers, `model_usage`, the dead-letter replay and the
  idempotency key all gain an owner argument or an owner join, and every call site
  changes. The compiler finds the typed ones; the tests must pin the untyped SQL.
- Per-workspace files mean per-workspace backups, keys, migrations and restore
  drills. That is more operational surface than one shared file, and it is the
  price of a boundary that does not depend on a `WHERE` clause being remembered.
- Costs stop being global: `model_usage` becomes attributable to a workspace
  through its job, which is what a paid pilot needs but also means a spend query
  must join jobs rather than scan one table.
- A future Postgres move is a real adapter, not a flag: every method's owner
  check has to be reproduced, and the RLS policies have to be tested against a
  second connection. "A local change behind the store port" (`docs/architecture.md`)
  remains true at the interface, not at the cost.
- The `snapshots` exception is unchanged, and in `v1.0` it is narrower than it
  looks: content addressing still dedupes inside one workspace.
- No frozen path is touched. The ledger, the verifiers, the domain gate engine and
  the promotion rule are unchanged; this ADR decides storage, identity and the
  route boundary, and nothing here relaxes a hard gate.

## Risk and rollback

The risk is a half-applied boundary: a table gains the column but one read path
still queries by id alone, which is exactly the current state of `jobs`. The
implementation must land with a fixture that every root table carries a `NOT NULL`
owner column and with a cross-owner test per store method, in the shape of
`packages/store/test/owner-scoping.test.ts`. A migration that fails halfway is
covered by the backup-and-restore path (`#206`); the new columns are additive, so
the pre-migration file opens under the previous build once restored.

This record itself changes no runtime behaviour. Reverting it removes a decision,
not a capability.

## Reconsider when

- The first paid pilot signs a contract that requires two workspaces behind one
  endpoint, or a second human needs a role inside one workspace: then membership
  and roles are the next decision, and this record's item 1 is the contract to
  check them against.
- A week of production metrics crosses the item 4 trigger (p95 write > 50 ms or
  `SQLITE_BUSY` > 1% of writes): then the Postgres adapter is justified by a
  measurement rather than by ambition.
- Snapshots outgrow one workspace's database and a shared content store is
  proposed: then item 6's "serve by hash, do not gate on owner" is the rule to
  preserve.
