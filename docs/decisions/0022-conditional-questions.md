# 0022 — Conditional questions and a visible skip trace

- Status: accepted (T2)
- Date: 2026-11-29
- Decision owner: HugoXK
- Context issue: #30

## Context

Some questions only make sense after another answer: a BSL-2 host question, a
readout that exists only for one assay. The interviewer already honoured
`dependsOn` in memory (the type and `questionApplies` came in with the
answer-kind work), but the contract did not:

- `data/schemas/idea.schema.json` had no `dependsOn`, so the schema — the
  source of truth — described a question that cannot have a condition, and the
  generated types said the same.
- A skipped question left **no trace in the constraint state**. "Not asked
  because it does not apply" was indistinguishable from "lost", which is the
  failure mode a skip trace exists to prevent.

## Decision

1. **Shape: `dependsOn: [{ variable, equals }]` with ALL semantics.** The
   question applies only when every condition holds. `equals` is restricted to
   `string | number | boolean | null` because the runtime compares with
   `Object.is`; the schema (`idea.schema.json` `$defs/question_dependency`) and
   the runtime type are the same shape — `QuestionDependency` aliases the
   generated `IdeaQuestionDependency`.
2. **Every skip is recorded in the constraint state** as
   `skipped_questions: [{ question_id, variable, unmet: [{ variable, expected,
   actual, answered }] }]`. It is recomputed by `createConstraintState` and
   `answerConstraint` — the two write paths that receive the question list. The
   lower-level `setConstraintVariable` does not know the questions, so it leaves
   the trace untouched; callers that mutate answers directly must re-derive it.
   `answered: false` with `actual: null` means the source variable was never
   answered; a different value means it was answered and does not match. A skip
   reason that cannot tell those apart is not a reason. The trace records
   **current inapplicability**, not history: if a dependency's source answer later
   changes, a question can appear in `skipped_questions` while its own earlier
   answer is still stored. That is accurate about applicability and is not sold as
   a record of whether the question was ever asked.
3. **The schemas stay the single source of truth.** `idea.schema.json` gains
   `$defs/question_dependency`; `constraint-state.schema.json` gains
   `$defs/skipped_question` and `$defs/unmet_dependency`. The generated types
   (`packages/core/src/generated/schemas.ts`) are regenerated in the same
   commit, and the #114 drift test enforces that. `OpenQuestion` gains the
   optional `dependsOn` so the hand-written `Idea` stays equal to the generated
   one.
4. **Authoring rules live with the pack contract.** `docs/vertical-pack.md` is
   the page that explains question authoring, so the AND rule, the scalar
   `equals` restriction and the skip-trace semantics are stated there.
5. **Fixtures:** `data/fixtures/idea/valid.json` carries a conditional open
   question, `data/fixtures/constraint-state/valid.json` carries a skip trace
   with both an answered and an unanswered source, and schema tests pin that an
   array `equals` and an `answered`-less skip entry are rejected.

### Tier

T2 — a canonical schema under `data/schemas/`. It is not a frozen path (ledger,
verifier, gate engine, promotion rule), so owner approval beyond the ADR review is
not required.

## Alternatives

- **ANY / OR semantics, or a set of values in `equals`.** Rejected: no pack needs
  a disjunction today, and `Object.is` cannot express "one of". If OR is needed,
  the shape grows an explicit `anyOf` key instead of overloading `equals`;
  guessing now would make every future condition ambiguous.
- **Keep the skip implicit (just `questionApplies`).** Rejected: that is the
  silent drop this decision exists to remove; a caller cannot audit what the
  interviewer decided not to ask.
- **Derive the skip trace on read instead of storing it.** Rejected: the state is
  the record and it is what the CLI/API return; recomputing in one place at write
  time keeps that record honest, and the write paths are the only ones that
  change the answers.

## Migration

Additive, no data rewrite. `dependsOn` and `skipped_questions` are optional in
both schemas, so every stored `constraint-state` row written before this change
still validates and simply has no skip trace until its next answer. No replay
fixture needs editing; `data/fixtures/` gains the new fields to prove the schema
accepts them.

## Consequences

- A `multi` (multi-select) question cannot be the source of a dependency: there
  is no membership operator, only scalar equality. Adding one needs a new `in`
  key and a decision of its own.
- Arrays and objects can never be compared by a dependency; the schema rejects
  them rather than letting `Object.is` return false forever.
- Rollback is deletion: drop the two schema fields, the generated additions and
  `skippedQuestions`; old rows stay valid because the fields are optional.
