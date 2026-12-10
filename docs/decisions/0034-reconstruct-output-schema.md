# 0034 — The model wire contract is a canonical schema, with caps and no unknown fields

- Status: accepted (T2; a PASS at the tip is the gate)
- Date: 2026-12-01
- Owner: HugoXK
- Issue: #181
- Decision owner: HugoXK (repository owner)

## Context

`docs/architecture.md:188-198` (`exactly three hypotheses`) claimed that the model adapter "enforces a strict
JSON contract: exactly three variants, non-empty assumptions and claims, claims
only `inferred`/`unknown`, and `confidence_basis: "C"`". The code enforced only
presence: `parseOutput` (`packages/adapters/src/model-reconstructor.ts`) checked
that each variant appeared somewhere, so a fourth duplicate `conservative` was
accepted; no array or string had a maximum; and because the object was rebuilt
field by field, an unknown key — including a root `confidence_basis: "A"` — was
silently dropped. The contract lived in the prompt and in prose, so none of
those failures could be judged by a test.

`packages/core/src/schema.ts` already had the canonical loader, the Ajv 2020-12
instance and `assertValid`; the repository had eight schemas and no schema for
the model wire shape.

## Decision

`ReconstructOutput` becomes the ninth canonical schema,
`data/schemas/reconstruct-output.schema.json` (Draft 2020-12,
`$id` `https://latent.dev/schemas/reconstruct-output.schema.json`), and the
adapter validates the parsed response against it before `parseOutput` rebuilds
the value.

- **Caps are contract values, kept in one place.** `title` 1..200, `one_liner`
  1..400, `hypotheses` exactly 3, hypothesis `statement` 1..2000, `assumptions`
  1..20 with `statement` 1..1000, `claims` 1..50 with `text` 1..2000,
  `open_questions` 0..20 with `question` 1..500, `variable` 1..200,
  `confidence` and `expected_information_gain` in `[0, 1]`. The adapter reads
  the schema; it does not restate the numbers in TypeScript.
- **Every object level is `additionalProperties: false`.** An unknown field is
  rejected, not dropped: the retry loop returns the error to the model once,
  and a second failure is `MODEL_INVALID_OUTPUT`. This closes the
  `confidence_basis: "A"` smuggling path.
- **Variant uniqueness is a code rule, not a schema rule.** JSON Schema cannot
  say "one of each enum value" without `contains`/`minContains`; `parseContent`
  therefore counts variants before validation and names the duplicate
  (`duplicate variant conservative`) while keeping the pre-existing missing
  variant message. The schema still caps the array at three.
- **The wire types come from the generated schema types.** The five hand-written
  interfaces in `packages/core/src/ports.ts` become aliases of
  `GeneratedSchemas.ReconstructOutput*`; the hand-written `HypothesisVariant`
  and `RiskLevel` unions stay as the stored primitives' types and are pinned to
  the wire enums by the existing `Equal<>` assertions in
  `packages/core/src/types.ts`.
- **`assumption_ids` leaves the wire contract.** No adapter ever filled it, so
  `develop()` linked every hypothesis to every assumption through a dead `??`
  branch. The field is not in the schema, a model that sends it is rejected, and
  the branch is gone. Linking a hypothesis to a specific assumption needs
  `develop()` to assign `asm_*` ids first; that is a separate card.
- **Validation error messages name paths, never content.** The adapter keeps at
  most four Ajv errors and 300 characters, so a private fragment echoed in a
  200000-character statement cannot reach a log or the retry prompt.

The port contract test `packages/adapters/test/reconstruct-output-contract.test.ts`
runs the same case table through `TemplateReconstructor` and
`ModelReconstructor` (offline `FetchLike`) and validates both outputs against
this schema.

It is not a frozen path (ledger, verifier, gate engine, promotion rule), so owner approval beyond the ADR review is not required. The change is confined to the adapter boundary, the schema registry, the generated types and the port aliases; no stored schema changes.

## Alternatives

- **Keep hand-written checks and add caps in TypeScript.** Rejected: the
  contract would live in two places (prompt prose and code), and the complaint
  in the issue is precisely that the schema is not written down.
- **`additionalProperties: true` plus a tested "ignore unknown fields" policy.**
  Rejected: the issue's premise is that silently ignoring a root
  `confidence_basis: "A"` lets the model smuggle a provenance claim. Rejecting
  is fail-closed and the retry loop can repair it.
- **Keep `assumption_ids` optional for forward compatibility.** Rejected: no
  producer and no consumer, and the `??` fallback fabricated a relation.
- **Put variant uniqueness in `uniqueItems: true`.** Rejected: that compares
  whole hypothesis objects, so two different duplicates still pass.
- **Raise the tier to T3.** Not needed: none of the frozen paths is touched, and
  the schema is a wire input, not a stored primitive with a migration.

## Consequences

- A model response that exceeds a cap or carries an unknown field is retried
  once and then fails as `MODEL_INVALID_OUTPUT`; the message names the failing
  path. A model that habitually returns long statements will now fail instead of
  being accepted.
- The gateway between prompt prose and code is narrower: changing a cap is one
  edit in `data/schemas/reconstruct-output.schema.json` plus a fixture, and
  `pnpm schema:types` regenerates the types.
- The schema is validated at the boundary and never stored, so there is no
  migration and no data repair; `data/fixtures/reconstruct-output/{valid,invalid}.json`
  exercise it, and `boundary.test.ts` must grow a case per schema.
- `TemplateReconstructor` output now passes the same contract test as the model
  adapter, so a change to its output shape fails there rather than drifting.
- `develop()` no longer writes `assumption_ids` on hypotheses; an idea produced
  after this change has hypotheses without assumption links until a later card
  assigns them.

## Risk and rollback

The change tightens acceptance, so the visible risk is recall: a previously
accepted model response can now be rejected. Rollback is one commit: delete the
schema, its fixtures and the contract test, revert the `schema.ts` registration,
the generated types, the `ports.ts` aliases, the `develop.ts` line and the two
`model-reconstructor.ts` changes, then run `pnpm schema:types`. Nothing is
stored by this schema, so no data repair follows, and the previous, looser
validation returns with the revert.

## Reconsider when

- A production model output routinely hits one cap (evidence: replay fixtures or
  provider logs), which would mean the cap is a performance value, not a
  contract value.
- The wire shape needs a field that was deliberately left out (for example a
  model-assigned assumption link); that is a new decision with a new ADR.
