# 0078 — A proposal's body may be edited by its author or a human

- Status: accepted
- Date: 2026-12-07
- Decision owner: Latent Product (`#480`), implemented by Latent Dev 2
- Context issue: #480 (builds on `docs/decisions/0061-suggestion-state-machine.md`)
- Risk tier: T2 (core state machine and audit semantics); no frozen path

## Context

`SuggestionBook.edit` checked the row's status and whether the payload changed,
but not who was editing. A model principal could rewrite a human's open proposal,
the event log recorded `suggestion.edited` with the model as actor, and a human
could then accept text the human never wrote. The audit trail was accurate about
the actor and useless as evidence of authorship.

`decide` already places authorization before state (`HUMAN_REQUIRED`). `edit` had
no equivalent layer.

## Decision

`edit` refuses a principal that is neither the proposer nor a human with a typed
`NOT_PROPOSAL_AUTHOR` error (HTTP 403), checked before the status check. The
message names the principal and `proposed_by`. A refused edit writes no row and
no event.

| proposer | editing principal | result |
| --- | --- | --- |
| model | the same model | allowed |
| model | a different model | `NOT_PROPOSAL_AUTHOR` |
| model | a human | allowed |
| human | the same human | allowed |
| human | a different model | `NOT_PROPOSAL_AUTHOR` |
| human | a different human | allowed today (see below) |

A human is allowed to edit a model draft on purpose: editing before a decision is
the human's normal action, and refusing it would make the proposal read-only to
the only principal allowed to decide it.

**Limit, stated plainly.** The principal model has one human owner; per-owner
scoping (#165) has not landed, so the store cannot distinguish "another human".
The last row therefore allows a second human principal to edit a human proposal.
When #165 lands, the author check tightens to "author or the owning human" and
this table loses that row. No field was added to the schema; the rule reads only
`proposed_by` and `principal.kind`.

## Consequences

- `packages/core/test/suggestions.test.ts` gains the refusal cases and the two
  allowed author paths. The model-edits-human case is the card's named failure.
- `docs/decisions/0061` still owns the state machine; this record adds the edit
  authorization layer.
- No event type, payload shape or schema field changed.
