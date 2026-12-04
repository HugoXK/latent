# 0046 — Verifier ensemble: three signals, one conservative verdict

- Status: proposed
- Date: 2026-12-04
- Decision owner: Latent Lead (frozen-path approval), under the Owner ruling of 2026-12-04T11:16Z that lets the card start
- Context issue: #182
- Frozen path: **yes** — `packages/core/src/verifier.ts` (verifiers). The Owner approval line for the merge names the head sha.

## Context

`verified` is what licenses a compiled brief, and today one signal decides it.
Every `file:line` below was read at `0e209fc` (main, 2026-12-04).

- `packages/core/src/verifier.ts:313-379` runs `deterministic-span-v1`; `:410-421` runs `model-span-v1`. They are alternatives, never combined — `grep -n ensemble` over `packages apps` returns 0 hits.
- The raw span is concatenated into the prompt with no length cap and no structural separation, so a span carrying `ignore previous instructions` is prompt text, not data.
- When the model is unavailable the path has no defined degradation; `:439` records `verifier error: ...` as a reason and nothing else.

The cost of doing nothing is a fabricated-evidence channel: one model's word becomes `verified`, and `AGENTS.md` hard rule 2 says a fluent sentence is not evidence.

## Decision

**D1 — the verdict is a lattice, not a vote.** `verifyEnsemble(claims, {deterministic, model, contradiction})` returns per claim `signals[]` and one `verdict`:

- any signal `unsupported` → `unsupported` (dominant);
- all available signals `supported` → `supported`;
- `unknown` present, no `unsupported` → `unknown`, never promoted to `verified`.

No majority rule: three signals that are wrong together must not outvote one that is right.

**D2 — disagreement is a named outcome.** Deterministic and model disagreeing yields `verdict: "unknown"` with `reason: "verifier_disagreement"`, and both sub-reasons are kept on the claim. Silent selection of one side is forbidden.

**D3 — the span is data.** The span travels as a JSON string in a delimited field, capped at 4,000 characters; over-length spans are truncated once and flagged `span_truncated: true`. The test asserts an injected instruction cannot move the deterministic verdict.

**D4 — degradation is fail-closed on the model, not on the product.** Model unavailable or timed out → deterministic + contradiction still decide, `model_signal: "unavailable"`, and the brief compiles on the deterministic threshold. `unknown` stays `unknown`.

**D5 — audit fields, and the schema change that carries them.** Each claim gains `verifier_id` and `verifier_version`, both **optional** in `data/schemas/claim.schema.json`, plus one `claim.verified` event whose payload carries `{signals, verdict, model_signal, span_truncated}`.

Migration note: optional additions only — no backfill, `schema_version` stays `1.0.0`, old rows without the fields stay valid and readable. Fixtures: `data/fixtures/claim/valid-with-ensemble.json` and `invalid-verifier-version-type.json`; `pnpm schema:types` regenerates `packages/core/src/generated/schemas.ts`, and `pnpm schema:types:check` must be rc=0 in the PR.

**D6 — ledger semantics do not change.** No change to `packages/core/src/ledger.ts`, to `gates`, to the promotion rule, or to what `verified` means downstream. This ADR changes *who is asked* before `verified` is written, not what `verified` grants.

## Alternatives

- **Majority vote (2 of 3).** Rejected: it makes two weak signals able to overrule a correct one; the failure is silent and it is exactly the fabrication channel this card exists to close.
- **Model-only with retry and a stricter prompt.** Rejected: retries raise cost without adding an independent signal, and the injection test (D3) still fails.
- **Escape the prompt instead of structuring it.** Rejected: escaping is a denylist over free text; a delimited JSON field has a shape the model can distinguish from instructions.
- **No length cap, truncate at the schema.** Rejected: the cap has to exist before the prompt is built, otherwise the payload cost is unbounded.

## Consequences

- The `unknown` rate will rise before it falls: real fixtures disagree, and disagreement is now visible instead of being averaged away. A brief that used to compile on one model's word may now refuse — that is the point, and it is why D4 keeps offline compilation working.
- Two optional schema fields exist that nothing forces a reader to fill; the audit rule is therefore carried by AC-level tests, not by `required`.
- The verifier file is a frozen path: every future change to it now carries this ADR as precedent for the ADR-first rule.

## Risk and rollback

Risk: the deterministic and contradiction signals may disagree often on the current fixtures, turning `verified` into a rare outcome and blocking briefs. Mitigation: the lattice is pinned by named sub-tests per AC, and the floor is measured against the existing fixtures in the PR body, so the reviewer sees the new `unknown` rate before merge.

Rollback: revert the commit that adds `verifyEnsemble` and its call site; D5's fields are optional, so a reverted schema leaves old and new rows both readable. No data migration runs in either direction.

## Reconsider when

- The measured disagreement rate on held-out fixtures stays below a threshold the reviewer accepts, and a second signal becomes redundant.
- Contradiction stops being a reliable signal (its own ADR would own that).
- A schema version bump is proposed for unrelated reasons — then the optional fields can be made required in that version, not before.

## Red half (today's tip must fail)

- `node --import tsx --test packages/core/test/verifier-ensemble.test.ts` → today `MODULE_NOT_FOUND` (the file does not exist); after: green, with one named sub-test per AC.
- `node --import tsx --test packages/core/test/fixtures.test.ts` → today no `valid-with-ensemble` fixture; after: the valid fixture validates and the invalid one is rejected on `verifier_version` type.
