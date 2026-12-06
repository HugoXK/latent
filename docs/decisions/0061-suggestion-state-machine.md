# 0061 — Suggestions are a state machine, and only a human decides

- **Status:** Accepted
- **Date:** 2026-12-05
- **Issue:** [#201](https://github.com/HugoXK/latent/issues/201)
- **Risk:** T2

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

## Frozen paths

This change adds a review surface for proposals; it does not touch the ledger,
the verifiers, the gate engine or the promotion rule. A suggestion is advisory:
accepting one changes a row in `suggestions` and writes an audit event, and
`compileBrief` still reads the idea's own claims and gates. The frozen paths are
therefore unchanged.

It is not a frozen path (ledger, verifier, gate engine, promotion rule), so
owner approval beyond the ADR review is not required.

Wiring a suggestion into the promotion rule would be a different decision: it
would change a frozen path and require the owner approval that path names. This
ADR does not authorize that, which is why "accept" here means "a human agreed to
this proposal", not "this proposal now counts as evidence".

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
