# 0084 — one entry point for promotion, enforced by the schema and by `promote()`

- Status: accepted
- Date: 2026-12-07
- Amended: 2026-12-08 — the restored record is validated where it is accepted, and
  the source comment says what the code can know (`#545` review `6231995913`,
  findings 1 and 2).
- Decision owner: Latent Dev 3, on the Owner ruling recorded in #158 (2026-12-04T11:18Z: "buildable now")
- Context issue: #158
- Risk tier: **T3**. The promotion rule is a frozen path (AGENTS.md §5); this ADR,
  the PASS and the owner approval in #158 are the three conditions for merging it.

## Context

The promotion rule lived in two pure predicates — `gatesPromote` in
`packages/core/src/gates.ts` and the `verifying → viable` edge in
`packages/core/src/state.ts` — and had no production caller. The only application
path that crossed that edge was `compileBrief`, which happens to be stopped earlier
by the compiler's `BLOCKING_GATES` judgement. The boundary was therefore safe by
coincidence, not by construction: any embedder holding a `Store` could write
`putIdea({ ...idea, status: "viable" })` and the schema accepted it, because
`status` was a bare enum and nothing required gate evidence.

Two independent failures followed from that shape. The persistence boundary could
be crossed with one line of caller code, and no test pinned the crossing as
refused. And the actor that promoted an idea was never recorded, so a `viable`
row could not answer who made it viable or on which gates.

`#157` (one invariant, one enforcement point) set the rule this card follows:
every invariant names one enforcement point, and the enforcement is the thing a
test deletes to watch the invariant fail.

## Decision

**The structure is enforced by the schema, the semantics by `promote()`, and
`transition()` refuses a move to `viable` that does not carry a restored record.**
The record itself is trusted: this ADR claims a shape and a single creation path,
not proof of the evidence inside it (see Consequences).

1. `data/schemas/idea.schema.json` gains a `promotion` object
   (`{actor, at, gate_ids, mode: "gates"|"waiver", reason}`) with
   `gate_ids` of at least one element, and one `allOf` conditional:
   `status ∈ {viable, briefed}` requires `promotion`; every other status forbids
   it (`else: {properties: {promotion: false}}`). `store.putIdea` already calls
   `assertValid`, so the store needed no second guard: the schema is the single
   structural enforcement point. That check is structural only — it validates the
   record's shape and never resolves `gate_ids` against the gates the row's
   history recorded, so a caller that supplies an invented `gates` record still
   writes a `viable` row.
2. `packages/core/src/state.ts` gains `promote(idea, gates, actor, options)`, the
   only function that creates a promotion record from gates. It refuses a
   blocking gate with `NOT_PROMOTABLE` naming the gate ids, an empty gate set
   with `NOT_PROMOTABLE` (a `viable` row without gate ids is invalid by
   construction), a non-human waiver actor with `HUMAN_REQUIRED`, and a blank or
   non-string waiver reason with `REASON_REQUIRED` (the type is checked because
   JSON and argv are untyped; a `TypeError` would surface as a 500 instead of
   the rule refusal). On success it returns the idea at `version + 1` with the
   promotion record, and `gatesPromote` finally has its production caller.
3. `transition(idea, "viable")` throws `PROMOTION_REQUIRED` before the `ALLOWED`
   lookup unless the caller passes `options.restore`, so the message names the
   rule rather than "illegal transition". `restore` is a plain caller-supplied
   object: the runtime can see that a record is present but not that it came from
   the idea's history, so this refusal guards ordinary callers and is not proof of
   provenance. `promote()` is the intended move into `viable`;
   `grep -rn "to === \"viable\"\|applyPromotion("` shows the two sites involved.
   **Amended (`#545` finding 1):** the record is also checked for coherence at the
   point where it is accepted (`assertRestorablePromotion`): at least one
   `gate_ids` entry, an actor kind of `rule | model | human` with a non-empty `id`
   when present, an ISO `at` that is not after the transition, and `mode` of
   `gates | waiver`. A failure is `INVALID_PROMOTION_RESTORE`, so a record
   asserting that no gate ran (`gate_ids: []`) can no longer reach `viable` through
   the revive hatch. This is still coherence, not provenance — an invented
   non-empty id passes, and the boundary stays as the Consequences state it.
4. `application.ts` exposes `promote(ideaId, options)` and appends one
   `idea.promoted` event (`gate_ids`, `mode`, `actor_kind`, `version`).
   `compileBrief` promotes through the same function instead of transitioning, so
   the brief path and the explicit path cannot diverge.
5. A waiver records *who* decided; it does not waive a blocking gate. A gate that
   is `fail` or `unknown` is still waived through `decideGate`, which has required
   a human and a reason since before this card. Allowing `mode: "waiver"` to
   bypass `gatesPromote` would have created the second path this card removes.
6. The actor is the **authenticated principal**, not a request field.
   `createApplication` defaults it to
   `{kind: deciderOf(principal.kind), id: principal.id}` — `deciderOf` maps
   `human | agent | service` onto the schema's `human | model | rule` — and
   `POST /v1/ideas/{id}/promote` records the principal `installAuth` resolved
   for the request, falling back to the deployment principal. A body that
   restates `actor.kind` with another kind is refused with
   `400 ACTOR_KIND_MISMATCH`; the body's `actor.id` is not read. Without this,
   a `service`/`agent` token could send `actor: {kind: "human"}` (or omit the
   field) and take an idea to `viable` on a waiver no person took.
7. `$defs/promotion` gains its own conditional: `mode: "waiver"` requires
   `actor.kind: "human"` and a non-blank `reason`. `promote()` already refused
   both, but the schema is the structural enforcement point (`#157`) and an
   embedder calling `store.putIdea` directly bypassed the use case. The
   conditional is pinned by two invalid fixtures and one valid waiver fixture.

Migration boundary: **read old, refuse new**, the same rule as `#163` and
ADR 0037. A row stored before this change has no `promotion` and stays readable
(`getIdea`/`listIdeas` do not validate); the next write of that row is refused.
A legacy `viable`/`briefed` row is readable but read-only: `compileBrief`
refuses it with `422 PROMOTION_REQUIRED` instead of writing it back without the
field, and `promote()` cannot re-promote it (`viable` has no edge back to
`verifying`), so an operator has to migrate it out of band, for example by
developing the same fragment into a new idea. No backfill, no `schema_version`
bump.

Why no `schema_version` bump: `schema_version` marks a *breaking* change to the
row's shape. `promotion` is additive and conditionally required — every row this
version writes is valid under the old schema too, so a reader pinned to `1.0.0`
keeps reading new data correctly. The bump would be a false signal.

## Alternatives

- **A guard in `store.putIdea`.** Rejected: it duplicates a rule the schema can
  state, and `#157` requires one enforcement point. `assertValid` already covers
  the conditional (pinned by `packages/store/test/store.test.ts`).
- **A required `promotion` argument to `transition()`.** Rejected for this card:
  `transition` is a pure state machine used by the compiler and the parked/killed
  edges; widening its signature would force every caller to fabricate a promotion
  to ask for an unrelated move. The `PROMOTION_REQUIRED` refusal is the smaller
  blast radius and the test names it directly.
- **`promotion` allowed in every status.** Rejected: a `parked` or `learned` row
  carrying a promotion asserts a claim about the present from a decision about the
  past. The current status is the only thing that may require it.
- **Recording the actor only in the event, not in the row.** Rejected: the row is
  what every reader sees; an event the reader has to join is exactly the fabricated
  evidence `AGENTS.md` §2 forbids.
- **Waiver bypasses blocking gates.** Rejected as above: it would recreate the
  bypass and make `NOT_PROMOTABLE` advisory.

## Consequences

- An embedder can no longer write `viable` **without a promotion record**: the
  write fails at the store with `SchemaValidationError` at `#/allOf/0/then/required`
  when the promotion is missing, and at `#/allOf/0/else/properties/promotion/false`
  when one is present in a status that cannot carry it. The record's *contents*
  stay a claim by whoever wrote them: `putIdea` does not check `gate_ids` against
  the idea's recorded gates, and only `promote()` calls `gatesPromote`. A forged
  `mode: "gates"` record with invented ids therefore still writes a `viable` row.
  Closing that is a store-side check and a later card; this ADR does not claim it.
- `compileBrief` on an idea with no gates now refuses (`NOT_PROMOTABLE`: no gate
  evidence) instead of compiling. Every caller that compiles a brief must have
  recorded gates — the iGEM pack produces them at `develop`, so the normal path is
  unaffected. This is the behaviour change that closes the bypass.
- `viable → parked`/`killed` drops `promotion` from the head: the destination
  status forbids the field, and `transition` removes it rather than writing a row
  the schema refuses. The record is not lost — the version that carried it stays
  in the history, and `reviveIdea` reads it back with `listIdeaVersions` and hands
  it to `transition` as `restore`, so a revived idea returns to `viable` with the
  same promotion (same `gate_ids`, same `at`) instead of needing a second
  promotion path. `restore` is caller-supplied: `transition` checks that a record
  is present and coherent — since `#545`, an incoherent one (no gate ids, an
  unknown actor, an `at` after the move) is refused with
  `INVALID_PROMOTION_RESTORE` — but never where it came from, so the revival
  guarantee is what `reviveIdea` does with `listIdeaVersions`, not something the
  type enforces. A revived row whose history is missing the record is refused as
  `IDEA_INVALID_TRANSITION` rather than promoted again; this is the deliberate
  cost of not letting `revive` mint evidence. Any other transition out of
  `viable`/`briefed` (back to `verifying`) also drops the field: the idea has to
  be re-promoted against the gates it now has.
- The HTTP edge answers `422 NOT_PROMOTABLE` / `HUMAN_REQUIRED` / `REASON_REQUIRED`
  for a rule refusal and keeps `409` for an illegal move (e.g. `BLOCKING_ASSUMPTIONS`
  before verification starts). The CLI exits `3` with `NOT_PROMOTABLE` in the
  first stderr line.
- `promotion.actor` records the calling principal: the token principal on HTTP
  (the deployment principal is the local default) and `LATENT_PRINCIPAL_KIND` on
  the CLI, mapped through `deciderOf` to the schema's `rule | model | human`. A
  deployment configured as `agent` or `service` therefore cannot take a waiver,
  and a request that claims another kind answers `400 ACTOR_KIND_MISMATCH`
  instead of being recorded. What remains #164/#166's is per-token identity on
  the CLI and on the routes that still read a principal from the body
  (suggestions, outcomes); the promotion record no longer does.
- The readiness projection (`#503`) still lists `BLOCKING_GATE`; it does not yet
  name the empty-gate-set refusal. That projection is read-only and is not the
  enforcement point; the gap is recorded here so it is not mistaken for coverage.

## Risk and rollback

Risk: a caller that relied on writing `viable` directly now gets a typed refusal;
a brief compiled on an idea with no gates now fails. Both are the intended
tightening, and both are covered by tests at the four entry points (core, store,
server, CLI).

Rollback: revert the schema conditional and the `promotion` property, and revert
`state.ts` to the `verifying → viable` edge. No data migration is needed in either
direction: no row is rewritten by this change, and rows written with a promotion
stay readable by the reverted code because `additionalProperties` was already
`false` only for the new object, not for the idea.

## Reconsider when

- A deployment needs more than one principal at the CLI edge: today the CLI
  resolves one principal from its environment, so `promote` records that one.
- A production path needs `viable → parked` with the evidence retained: that
  requires deciding whether `promotion` survives the move, which changes the
  schema condition and belongs in a new ADR.
- The readiness projection must name every `compileBrief` refusal: add the
  empty-gate-set blocker and pin it with a test, or delete the claim that it is a
  projection.
