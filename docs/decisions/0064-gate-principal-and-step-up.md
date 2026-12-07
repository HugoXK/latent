# 0064 — A gate decision names its principal, and a waiver names its approval

- Status: proposed (T3, frozen path; a PASS at the tip and Owner approval are the gate)
- Date: 2026-12-06
- Decision owner: Latent Dev 2 (implementation); merge gate is the review PASS plus Owner approval
- Context issue: #166 (group G1: #165, #166, #167, #168)

## Context

"Humans decide" was a hardcoded string. `createApplication().decideGate` wrote
`decided_by: "human"` for every caller, `decideGates` did the same, and the gate
engine accepted whatever `by` the caller passed. The server route did not send a
decider at all, so every HTTP decision was recorded as human. The only step-up
evidence a waiver carried was a free-text reason.

`#164` (auth) is not merged. Its principal module is: `resolvePrincipal` reads a
deployment's `{id, kind, ownerId}` from the environment and refuses an unknown
kind. That is the seam this card consumes; it does not invent identity.

## Decision

1. **The engine takes a principal, not a label.** `decideGate(gate, status,
   decision, reason, now)` now receives `{principal: {id, kind}, approval_id}`.
   The caller can no longer name itself `human`; `kind` is resolved by the
   deployment (`principal.ts`) or injected by a test, never read from a request
   body.
2. **What a non-human may decide.** A hard gate (`hard !== false`) can only be
   passed by a human; any gate can only be waived by a human. A soft gate may be
   passed by an agent, which is the "model proposes" half of the product rule.
   A non-human pass or waiver raises `HUMAN_REQUIRED`; the API answers `403` and
   the CLI exits `3` with code `HUMAN_REQUIRED`.
3. **A waiver is one piece of evidence in two halves.** `waived` requires a
   non-empty `reason` *and* a non-empty `approval_id`. Missing either raises
   `APPROVAL_REQUIRED`; the API answers `400`, the CLI exits `3` with the same
   code. Before this, a waiver needed only a reason, and a missing reason was
   `REASON_REQUIRED`. Reporting one code for either half is deliberate: a caller
   that supplies only a reason has not made partial progress, and the old code
   let it read "reason accepted, approval later".
4. **The schema is untouched.** `gate.schema.json` allows `rule | model |
   human`, and this card does not migrate it. `decided_by` is mapped from the
   principal kind: `human → human`, `agent → model`, `service → rule`. The audit
   event carries the truth (`principal_id`, `principal_kind`); the stored enum
   keeps its published meaning. Renaming or extending that enum is a schema
   change with its own ADR.
5. **The audit row names all of it.** `gate.decided` data now carries
   `gate_id` (single) or `all: true` (bulk), `status`, `decided_by`,
   `principal_id`, `principal_kind`, `approval_id` and `reason`. A refused
   decision appends nothing: the engine throws before the transaction opens.
6. **The option seam is on the application, not the route.** `DecideGateOptions`
   gains `approval_id` and `principal`. The HTTP route reads `approval_id` from
   the body; it does not read a principal. The CLI gains `--approval-id` and
   passes the deployment principal it already resolved.
7. **`approval_id` is an opaque record id today.** There is no approval table in
   this repository yet (`#164` owns identity, and no card defines a confirmation
   record). The engine therefore checks presence and shape, not existence, and
   the ADR says so instead of claiming verification. When `approval.granted`
   lands, the application layer is the place to bind this id to a stored event;
   the engine stays a syntax check on its input.

## Consequences

- A local install still decides as `local`/`human`; nothing changes for the
  single-user path except the audit payload and the waiver requirement.
- The API contract moves: `HUMAN_REQUIRED` is `403` (was `409`),
  `APPROVAL_REQUIRED` is new at `400`, `REASON_REQUIRED` is retired from the
  gate path. `docs/api.md`, `docs/security.md` and `docs/invariants.md` say so.
- The invariant row `hard-gate-human` now pins
  `const needsHuman = status === "waived" || (isHard && status === "pass");`
  instead of the old `by !== "human"` string comparison, because the guard
  moved from a caller-supplied label to a resolved principal.
- An agent token cannot pass a hard gate, but a caller that can set
  `LATENT_PRINCIPAL_KIND=human` can. That is a deployment boundary, not a gate
  bug: process-level identity is `#164`'s job, and until then the server's
  loopback binding is the control (`docs/security.md`, S row).

## Alternatives rejected

- **Add `agent` to `GateDecider`.** A schema change and a migration for a value
  that the audit event already carries separately. Rejected as scope.
- **Require a stored approval event now.** No path can create one, so the rule
  would make waivers impossible rather than safe. Rejected until the approval
  record exists; recorded as a boundary in point 7.
- **Keep `REASON_REQUIRED` and add `APPROVAL_REQUIRED`.** Two codes for one
  incomplete fact invites a caller to treat the first as accepted. The card
  names one code; the ADR explains why.
