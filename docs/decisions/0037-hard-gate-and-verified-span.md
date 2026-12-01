# 0037 — The hard gate and the verified span are schema rules

- Status: accepted (T2; Lead ruling `7322183923`; owner approval not required at
  this tier, and this ADR is the record the T2 rule asks for)
- Date: 2026-12-02
- Owner: HugoXK
- Issue: #163
- Decision owner: HugoXK (repository owner), ruling delegated to the Lead in
  `7322183923`
- Note on numbering: `0036-contradicted-claim-blocks-brief.md` landed with
  `#161`/`#306` at `2f424378` before this card branched, so the next free number
  was `0037`.

## Context

Two invariants were prose, not contract, at `2f424378`:

1. **Hard gate.** `data/schemas/gate.schema.json` carried the rule only in the
   `hard` property's `description` ("If true, decided_by must be 'human' for pass
   or waive"). `{"status": "pass", "hard": true, "decided_by": "model"}`
   validated, and so did the same object with `hard` absent — `"default": true`
   makes an absent `hard` hard. The verb that decides is `waived`, the enum's
   word, not `waive`.
2. **Verified span.** `data/schemas/claim.schema.json` allows `status:
   "verified"` with `$defs.source.span: null`, because the span property is
   `["string", "null"]`. "Verified" therefore did not mean what AGENTS.md rule 2
   says it means.

The same claim rules also existed a second time in code:
`validateClaim` (`packages/core/src/ledger.ts:9-60`) hand-wrote five checks, and
`compiler.ts:45` / `spec.ts:87` called it while the store never did. Two copies
of one rule is the drift AGENTS.md rule 3 forbids; the store is already the
enforcement point for every primitive (`assertValid` on every write), so the
schema is where the rule belongs.

## Decision

**The schema is authoritative for both invariants, and `validateClaim` is
derived from it rather than deleted.**

- `gate.schema.json` gains `allOf[0]`: if `status` is `pass` or `waived`, and
  `hard` is `true` or absent, then `decided_by` must be `"human"`. A soft gate
  (`hard: false`) may still be model-decided, and an `unknown` gate may still be
  rule-decided: those are the boundary, and both are fixtures.
- `claim.schema.json` gains four `allOf` if/then entries, in this order: (0)
  `verified` requires a source whose `span` matches `\S` (`contains` +
  `minContains: 1`); (1) `verified` forbids `confidence_basis: "C"`; (2)
  `contradicted` requires at least one contradiction; (3) a numeric `value`
  requires a `unit` that matches `\S`. The `confidence` range stays where it
  already was, in `minimum`/`maximum`; it is not duplicated.
- `$defs.source.span` stays `["string", "null"]`: an unverified source may carry
  no span. The verified case is constrained by `contains`, so no property type,
  enum or `schema_version` changes.
- `packages/core/src/schema.ts` gains `schemaErrors(name, value)`, the raw Ajv
  errors over the same compiled validators; `strict: false` is unchanged.
- `validateClaim` keeps its signature and all five codes and loses the
  hand-written predicates. It is a projection: `schemaErrors("claim", claim)`
  mapped through one declared table `CLAIM_RULE_CODES`
  (`#/allOf/0/` → `UNSUPPORTED_VERIFIED`, `1` → `C_CANNOT_BE_VERIFIED`, `2` →
  `CONTRADICTION_WITHOUT_SOURCE`, `3` → `NUMERIC_WITHOUT_UNIT`,
  `#/properties/confidence/` → `CONFIDENCE_OUT_OF_RANGE`). A schema error with no
  row does not become a `ClaimIssue` — the `id` pattern is a store rule, not a
  ledger diagnostic, which keeps `compiler.ts:122-130`'s code sets untouched.
- The gate rule has no code twin, so no runtime file changes for it: the store,
  the CLI and the server inherit it from `assertValid`.
- **Read old, refuse new.** Stored rows are not rewritten and no
  `schema_version` is bumped. `putClaims`/`putGates` validate on write;
  `listClaims`/`listGates` do not, so a pre-change row loads and round-trips
  unchanged and the same shape is refused if it is written again.

## Alternatives

1. **Keep the hand-written predicates and add the schema rules.** Rejected: that
   is two implementations again, and the moment they disagree the store and the
   compiler disagree about the same claim.
2. **Delete `validateClaim` and let the store be the only check.** Rejected: the
   five codes are load-bearing. `compiler.ts:122-130` builds the `citation` and
   `numeric` brief validators from exactly those codes, and `ledger.test.ts`,
   `contradiction.test.ts` and `units.test.ts` assert them; the compiler and the
   spec also run on claims that never went through a store.
3. **Make `span` a `string` and require it on every source.** Rejected: an
   unverified source legitimately carries no span — the rule is about the
   `verified` status, not about sources. This is why the constraint is
   `contains`, not a property type.
4. **Backfill or rewrite the store rows.** Rejected: a stored claim is history.
   Rewriting it would make the ledger claim a verification that never happened.
   The tightening is forward-only and the ADR says so; A5 in the card is the
   check.
5. **`strict: true` on Ajv.** Rejected here: it re-validates all nine schemas in
   this PR, which is a separate card. The mapping table absorbs nothing
   silently — a schema error with no row is simply not a ledger issue, and the
   mapping test asserts the schema and the code agree on every case.

## Consequences

- The store now refuses a `verified` claim with no span and a hard `pass` with
  `decided_by: model`, at every entry point, because the store is the single
  boundary.
- `validateClaim`'s behaviour is now a function of the schema: a rule added
  without a `CLAIM_RULE_CODES` row is enforced at the store but not reported as a
  `ClaimIssue`. That is the declared mapping's job, and the ADR says it instead
  of leaving it implicit.
- A pre-change row that is read back and then rewritten (`putClaims` with the
  same object) is refused. Callers that round-trip through the store after an
  edit hit the rule; that is the intended tightening and it is recorded here.
- The confidence check now reports through the schema's `minimum`/`maximum`, so
  the `ClaimIssue.message` text is unchanged but its provenance moved.

## Risk and rollback

- What this can break: a caller that wrote a verified claim with a URL and no
  span, or a hard gate decided by a model. Both were legal before and are
  refused now, which is the point; the blast radius is every `assertValid`
  write site, and the tests pin each one.
- Tier: the diff is `data/schemas/`, `packages/core/src/schema.ts`,
  `packages/core/src/ledger.ts` (projection only), tests, fixtures and docs. It
  does not touch the promotion rule or the `decided_by` publish semantics, so it
  is **T2** under `AGENTS.md`'s table and Lead ruling `7322183923`. If a reviewer
  computes T3 from the diff, the merge stops for the owner approval row; this ADR
  does not claim a tier the reviewer must accept.
- **Frozen path: yes.** `packages/core/src/ledger.ts` is a frozen path under
  `AGENTS.md` rule 5. This diff removes duplicated rule text from it and changes
  no ledger judgement: `blocksBrief`, `validateLedger` and the five codes keep
  their meaning, and the projection reads the same rules from the schema. The
  frozen-path sentence is here on purpose — the change is inside the list, not
  beside it.
- Rollback is `git revert <sha>`: the schemas, `schemaErrors`, the projection and
  the fixtures go back together, and the tests that pin the new behaviour fail
  with the revert, which is the signal rather than a silent regression.

## Reconsider when

- `#157` generalises the invariant policy beyond these two rules. If its table
  contradicts this enforcement point, this decision reopens rather than
  diverging.
- A stored row must be migrated rather than read-old: that is a separate decision
  about backfill and would need its own ADR and a `schema_version` bump.
- Another primitive needs a conditional rule. Then `schemaErrors` becomes the
  shared projection point and the mapping table grows a second consumer, which is
  the moment to check whether `validateClaim` should still be the only projection
  or whether a generic `projectSchemaErrors(name, table)` is warranted.
