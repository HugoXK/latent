# 0061 — Suggestions are a state machine, and only a human decides

- **Status:** Accepted
- **Date:** 2026-12-05
- **Issue:** [#201](https://github.com/HugoXK/latent/issues/201)
- **Risk:** T3

## Context

`AGENTS.md` says "a model proposes; a human decides anything that changes scope,
spend, safety or publication", and `docs/architecture.md` repeats it. Before this
decision the repository had no structure in which a proposal could exist:
`grep -rn "suggestion" packages` returned nothing, so the sentence was enforced by
nothing. A model principal could, in principle, accept its own proposal, and no
record distinguished a human's acceptance from a model's.

`#166` (bind human decisions to a human principal) is the card that makes
`principal.kind` available across the API. It is open and seated elsewhere. The
suggestion feature does not need the whole principal model — it needs a `kind` on
the actor of a decision — so it carries a local shape rather than waiting.

## Decisions

1. **The rule lives in core, as data.** `SUGGESTION_TRANSITIONS` is a table of the
   four legal edges (`proposed → accepted | rejected | withdrawn`,
   `accepted → withdrawn`), and `SuggestionBook` is the only code that applies it.
   The routes translate HTTP into the book and persist what it decided; the store
   writes rows without re-checking the transition. A second copy of the rule in SQL
   or in a route would be a second answer to "may this model accept it?", and two
   answers eventually disagree.

2. **Authorization is checked before the edge.** A model principal asking to accept
   gets `HUMAN_REQUIRED` whatever the row's status is. Checking the edge first
   would make the answer to "may I decide this?" depend on whether the suggestion
   happens to be open — the wrong dependency, and one that changes under a race.

3. **A model may withdraw only its own open proposal.** Withdrawing someone else's
   proposal, or withdrawing an already-accepted one, is `HUMAN_REQUIRED`: both are
   human acts. The card's "a model may only move to `proposed`/`withdrawn`" is a
   permission, not a blanket allowance.

4. **Every transition writes exactly one audit event; no write path is silent.**
   Each event carries `suggestion_id`, `idea_id`, `principal_id`, `principal_kind`
   and `at`, so "who accepted this" is answerable from `events` alone. `edit`
   records a field-level `{from, to}` diff, and editing to an identical payload is
   `SUGGESTION_NO_CHANGE` rather than a no-op write — an `suggestion.edited` event
   that changed nothing would be a false record, which is worse than a refusal.

5. **The principal is local to the module until `#166` lands.** `suggestions.ts`
   declares `Principal { id, kind: "human" | "model" }`; it is the same shape
   `#166` will introduce, and when that type exists this declaration is deleted in
   favour of the import. Recording this here is the point of the ADR: the choice is
   a deliberate bridge with an expiry condition, not an oversight.

## Consequences

- `403` appears in the OpenAPI contract for the first time, on the suggestion
  routes only. The spec test previously asserted that no `/v1` operation documents
  a 403 "until the server can return it"; the narrow rule ("only the suggestion
  routes may") keeps the original intent, which was to forbid documenting
  authentication responses that do not exist. `401` remains forbidden until `#164`.
- `suggestions` is appended to `packages/store`'s migration list after `#191`'s
  version-history migration (it was 9 → 10 when this ADR was written; the number
  moves with every append, so the position is the durable fact). The store gains
  `putSuggestion`/`getSuggestion`/`listSuggestions` and nothing else: it persists
  state, it does not interpret it.
- Suggestions are proposed against an `idea_id` that is not yet a foreign key.
  Making it one is `#201`'s follow-up when the API validates idea existence before
  a proposal, rather than after.
- When `#166` lands, the local `Principal` is replaced and the `HUMAN_REQUIRED`
  check becomes a property of the authenticated principal rather than of a request
  body field. The state machine does not change.

## Migration

- **Block 1 ships no on-disk state.** `SuggestionBook` lives in memory in
  `packages/core`: an accepted suggestion produces an audit event and nothing else.
  There is no table, no column and no backfill in this block, so merging it changes
  no database.
- The `suggestions` table is appended in **block 2** to `packages/store`'s
  `MIGRATIONS` array, after `#191`'s brief version-history migration. The store's
  `SCHEMA_VERSION` is computed as `MIGRATIONS.length`; the version number is a
  consequence of the append, never a literal in this document or in code.
- On an existing database the block-2 migration creates an empty `suggestions`
  table. Nothing is converted: before this card `grep -rn "suggestion" packages`
  returned nothing, so no prior table holds rows that would need rewriting.
- The split order is therefore part of the migration contract: block 1 merges
  first with an ADR that describes a table it does not create, and block 2 merges
  second with the migration the ADR describes. A reader of the block-1 tree must
  not look for the table there.
- Rolling back the block-2 migration means dropping `suggestions`; that loses
  suggestion rows only. They are advisory records — no ledger entry, no gate
  decision and no brief reads them.

## Alternatives

1. **Enforce the transitions in SQL** — a `status` column with triggers or a
   `CHECK` constraint. Rejected: the rule that matters is "a human decides", and a
   constraint cannot see the actor's `kind`. It would also be a second copy of
   `SUGGESTION_TRANSITIONS`, and the second copy is the one that drifts.
2. **Check the transition in the HTTP handler.** Rejected: the first route written
   would become the authority, and any second caller (CLI, test, future server
   route) would bypass it. The rule belongs where the state is applied.
3. **Wait for `#166`'s principal model** instead of declaring a local `Principal`.
   Rejected: `#166` is open and seated elsewhere, and waiting couples an unrelated
   card to `#201`. The local type is two fields and has a written expiry condition
   in the Decisions section; that is the smaller risk.
4. **A free-form `status` string** with the rule stated in prose. Rejected: this is
   exactly the pre-card state, where `AGENTS.md`'s sentence was enforced by nothing
   and could not be tested. A closed union plus a transition map is testable.
5. **Reuse the promotion rule's machinery** for approvals. Rejected: the promotion
   rule is a frozen path (`AGENTS.md` hard rule 5, T3 with owner approval), and a
   suggestion is not a promotion. Borrowing that engine would drag a frozen path
   into a `#201` change for no gain.

## Risk and rollback

- **A new `403` on the API.** The route-level authorization is the first `403` the
  OpenAPI document carries. The risk is a later route copying the `403` without an
  actual check; the mitigation is the spec test that enumerates the three
  suggestion routes and still forbids `401` and `403` elsewhere.
- **The local `Principal` diverges from `#166`.** Two shapes with the same name can
  drift. The expiry condition is written down, and when `#166` lands the local type
  is deleted rather than extended.
- **Block 1 alone cannot serve a real proposal.** The in-memory book loses its rows
  on restart. That is deliberate while there is no consumer outside tests; if block
  2 slips, block 1's body says so and no route claims persistence.
- **Documentation anchors do not move.** This block no longer touches
  `packages/core/src/application.ts`: the outcome verbs (`parkIdea`, `killIdea`,
  `reviveIdea`, `IdeaOutcomeError`) were carved out to their own carrier, so the
  `docs/security.md` repudiation anchor stays at `application.ts:682` and the
  **R** row gains only a note below the table. `check-doc-anchors` must still
  report `0 failed`; a moved anchor would mean the carve-out missed a line.
- **Rollback** is `git revert` of this block's merge: no data, no feature flag, no
  migration has run. After block 2 has been used, rollback also means dropping the
  `suggestions` table, which loses suggestions only.

## Frozen path

`#201` calls this a frozen path ("promotion/suggestion gate"); a declared frozen
path is T3 even though the four literal frozen paths (ledger, verifier, gate engine,
promotion rule) are untouched here. A merge therefore needs the normal PASS plus an
Owner approval recorded on the pull request by the delegated Chief. Until it exists,
the PR is draft.

## Reconsider when

- **`#166` lands.** Replace the local `Principal` with the shared type and make
  `HUMAN_REQUIRED` a property of the authenticated principal rather than of a
  request-body field. The transition table does not change.
- **`#164` adds authentication.** `principal_kind`/`principal_id` should come from
  the session, not from the caller's assertion, and the `docs/security.md` caveat
  that they are "stated by the caller and unverified" is deleted at that point.
- **A model must be allowed to accept** under an explicit human delegation. That is
  a promotion-rule change — frozen path, T3, owner approval — not a new edge in
  this table, and it needs its own ADR.
- **Suggestion volume or retention** makes a full scan or an unbounded table
  untenable. Adding indices or archival is a schema change: new ADR, migration and
  fixture, not an edit to `0061`.
- **A second write path appears** (another service writing suggestion rows).
  Re-open Decision 1 and move the transition check to the one place both paths
  share; do not let each writer re-check the rule.
