# 0077 — The idea outcome verbs are one state machine, exposed three times

Status: accepted (2026-12-07)
Supersedes: nothing. Related: 0044 (append-only outcomes), 0061 (`#201` verbs on the CLI).

## The decision

`park`, `kill` and `revive` are **three transitions of one state machine**, not three
features. The machine, its legality table and its 409 on an illegal move are
`packages/core/src/idea-outcomes.ts`; everything above it is transport. A surface may
render the three verbs, but it may not decide which of them is legal — it asks the machine
and renders the answer, including the refusal.

`park` and `kill` each carry a required reason. `revive` carries none, because the reason
already exists on the outcome record it reverses.

## Why it needs writing down

The three surfaces (`POST /v1/ideas/:id/{park,kill,revive}`, the CLI commands, and the
idea card) were built in separate PRs, and each one grew its own opinion about what a
refusal looks like. `#203` is the card that makes them agree: the HTTP layer returns the
machine's error code verbatim (`404` absent, `409` illegal transition, `400` missing
reason), the CLI prints the same code, and the card disables a verb the machine would
refuse rather than offering it and failing.

The rule that follows: **a surface that shows an outcome verb must reach the same machine.**
A second copy of the legality table is the defect this ADR exists to prevent.

## Consequences

- Adding a fourth verb means adding it to the machine first; the three transports follow.
- `apps/server/public/lib/outcomes.js` is the card-side projection of the machine: it
  answers "may this principal move this idea to that state, and with what reason" and
  nothing else. It is served by `STATIC_ROUTES` and imported by `app.js`, so it cannot
  drift silently — `ui.test.ts` fetches it.
- The state surface is not a frozen path. The frozen paths are the ledger, the verifiers,
  the gate engine and the promotion rule; this ADR changes none of them, which is why
  `#203` is T2 rather than T3.

## Not decided here

Whether a model may call `kill` at all. `#203`'s answer — it may not, and that refusal is
a `409` from the machine, not a check in a route — lives in `packages/core` and is tested
there.
