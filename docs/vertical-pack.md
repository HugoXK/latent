# Vertical pack

A vertical pack is the data a domain supplies: variables, questions, gates and a
brief template. The core has no `if vertical === "igem"` branch. The iGEM pack is
the first proof; a second vertical is a new pack, not a fork.

The type lives in [`packages/core/src/vertical.ts`](../packages/core/src/vertical.ts);
the validator is [`packages/core/src/pack.ts`](../packages/core/src/pack.ts).

## Contract

- `id`, `name` and `briefTemplate` are non-empty.
- Variable names are unique.
- Question ids and question variables are unique; every question variable is
  declared in `variables`.
- A `single` or `multi` question has options; option values are unique and every
  option has a label.
- A `text`, `boolean` or `number` question may have no options. `boolean` stores
  `true`/`false`; `number` stores a finite number and may declare `min`/`max`,
  which must be finite with `min <= max`. Bounds on any other kind are
  `BOUNDS_NOT_NUMBER`.
- A `dependsOn` entry names a declared variable; if that variable has options,
  `equals` must match one of them. Every entry must hold for the question to
  apply (AND). `equals` is a scalar (`string | number | boolean | null`); a
  multi-select answer cannot be the source of a condition, because the runtime
  compares with `Object.is`, not membership.
- At least one gate; gate keys are unique; every gate has a name, criteria and
  falsifier; `fallback` is one of `change_readout`, `change_host`,
  `reduce_scope`, `compute_only`, `none`.

Coercion is a boundary concern. `normalizeBoolean`/`normalizeNumber` accept
`yes`/`no`/`1`/`0` and numeric strings when a pack prompt is answered, while
`answerConstraint` takes only the typed value and refuses anything else with
`INVALID_CONSTRAINT_ANSWER`.

## Validate

```ts
import { assertValidPack } from "@latent/core";
import { igem } from "@latent/vertical-igem";

assertValidPack(igem);
```

`validateVerticalPack(pack)` returns every issue as `{ code, path, message }`;
`assertValidPack` throws `PackValidationError`. The iGEM pack test calls it, so a
broken pack fails CI.

## Authoring a new pack

1. Decide the constraints the interviewer must know. Put each one in `variables`.
2. Write the questions. Use `single` for a choice, `multi` for a set (equipment,
   no-go areas), `text` for a candidate or a sentence, `boolean` for a yes/no
   fact, and `number` for a quantity (with `min`/`max` when the range matters).
   Add `allowOther` when the list is not exhaustive.
3. Add `dependsOn` only when a question is meaningless without another answer.
   A skipped question is not dropped: the constraint state records it under
   `skipped_questions`, with the unmet conditions and whether the source
   variable was answered (`answered: false`) or answered differently
   (`answered: true`). A question merely waiting for its source answer is listed
   there too (`answered: false`), so the field means "not currently applicable",
   not "never asked": if the source answer later changes, a question can appear
   as skipped while its own earlier answer is still stored. Write the dependency
   against a single-value answer; an ANY/OR form does not exist yet.
4. Write the gates: a criterion, a falsifier, a fallback. A gate without a
   falsifier is not a gate.
5. Add a brief template and one illustrative replay case.
6. Run `assertValidPack` and the replay harness.

## What a pack does not own

A pack does not own the ledger, the verifier, the gate engine or the compiler. It
supplies data to them. That boundary is what lets the second vertical reuse the
core instead of copying it.
