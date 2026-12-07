# 0033 — Numbers and units are a verifier judgement, and one contradicting span vetoes

- Status: accepted (T3 on the frozen-path axis; a PASS at the tip **and** the
  owner approval recorded at that tip are the gates)
- Date: 2026-12-01
- Owner: HugoXK
- Issue: #162
- Decision owner: HugoXK (repository owner), signed through the delegated
  sprint authority recorded in the PR's `Owner approval — <head sha>` comment;
  the author does not sign it.
- Risk tier: **T3**. The card was triaged `risk:T2`, and
  `docs/code-standards.md:63-64` lists the verifier under `T2`, but makes "a
  frozen path" T3, `docs/code-standards.md:93` freezes the `verifiers`, and `AGENTS.md:58-60` requires
  owner approval for a change to one. This change adds a veto path inside
  `packages/core/src/verifier.ts`, so the conservative reading — the one ADR
  `0030` took for the same file — is T3. Nothing in the diff changes the tier
  downwards: no schema, no migration, but a real widening of what can veto.
- Numbering: the issue names `0031`, but `0031` is `#288`'s
  `0031-codeql-required-gate.md` and `0032` is `#185`'s application service
  layer, both on `main`; this decision takes the next free number.

## Context

`DeterministicClaimVerifier` judged support from words alone. `tokens()`
(`tokens`, `packages/core/src/verifier.ts:118-126` before this change) drops every token
shorter than three characters, so `10`, `ng`, `ml`, `mg` and `ug` never reached
the comparison. A claim that said `10 ng/mL` and a span that said `1000 ng/mL`
shared `{culture, reached}`, cleared the overlap threshold and were recorded as
`supported: true`; `10 mg/mL` versus `10 ug/mL` likewise. `units.ts` already had
`normalizeQuantity`/`compareQuantities`, but `checkNumericClaim` only compared a
claim with its own bounds, never a claim with its span. Separately, `firstSpan()`
returned only the first non-empty span, so a claim that carried a supporting
span and a contradicting span was still `verified` — `sources[]` entries after
the first were decoration.

Under `AGENTS.md` rule 2 a fluent sentence is not evidence and a fabricated
citation is a release blocker, so both gaps are defects, not polish.

## Decision

1. **A pure quantity gate between claim and span.**
   `packages/core/src/verifier-quantities.ts` exports `extractQuantities(text)`
   (a `<number> <unit>` pair, including `%`, `cfu/mL` and `°C`, with decimals,
   exponents and thousands separators) and `compareClaimToSpan(claim, span)`,
   which returns one of `AGREE`, `NUMERIC_MISMATCH`, `UNIT_MISMATCH`,
   `UNIT_NOT_COMPARABLE` or `NUMERIC_MISSING_IN_SPAN`. It imports only
   `units.ts`'s `normalizeQuantity`; `units.ts` is not changed.
2. **Comparable values speak through `normalizeQuantity`.** When both quantities
   normalize to the same base unit, their base values are compared (relative
   tolerance `1e-9`). `10 mg/L` and `0.01 g/L` are the same concentration and
   support; `10 ng/mL` and `1000 ng/mL` are not. When the values differ and the
   unit strings differ but the base unit is shared, the verdict is
   `UNIT_MISMATCH` (the claim and span are not stating the same quantity); when
   the unit strings are the same it is `NUMERIC_MISMATCH`.
3. **Unnormalizable units are compared by their literal unit string.** `°C`, `%`
   and `cfu/mL` have no entry in `units.ts`. Same unit string: compare values
   (`30 °C` vs `37 °C` is `NUMERIC_MISMATCH`). Different unit string: the gate
   parsed both quantities and cannot compare them, so the span **vetoes** with
   `UNIT_NOT_COMPARABLE` — `37 °C` against `300 K` is a contradiction, because
   `300 K` is `26.85 °C`. The exception is a numeral the extractor cannot read
   at all (a date, the unread endpoint of an en-dash range, a factor): that is
   undecidable, not a contradiction, and it is `fail` rather than `veto` (see
   4). No temperature-scale conversion is implemented; an offset guessed wrongly
   would let `30 °C` support `86 °F`, which is the fabricated-evidence door this
   gate exists to close.
4. **Every span is judged in one fixed order, and one contradiction vetoes.**
   `allSpans()` replaces `firstSpan()` in the deterministic verifier. Within a
   span the order is: prose overlap (too few terms is silent: it neither supports
   nor vetoes), polarity, chassis, the quantity gate's `NUMERIC_MISMATCH` and
   `UNIT_MISMATCH` vetoes, then the unparsed-numeral check, then
   `NUMERIC_MISSING_IN_SPAN`, and only after those the remaining
   parsed-but-incomparable `UNIT_NOT_COMPARABLE` veto. The quantity gate runs
   **before** the unparsed check because an extra digit is not a licence to ignore
   a parsed one: a span that carries a date *and* a quantity that contradicts the
   claim is still a contradiction (`10 ng/mL` against `on 2026-12-01 … 1000 ng/mL`
   vetoes with `NUMERIC_MISMATCH`).
   So `NUMERIC_MISMATCH` and `UNIT_MISMATCH` veto even when the same span also
   carries an unread numeral; a numeral the extractor cannot parse, or a claim
   quantity the span omits (`NUMERIC_MISSING_IN_SPAN`), fails that span closed
   when no such mismatch fired; and a parsed-but-incomparable
   `UNIT_NOT_COMPARABLE` vetoes only when nothing on either side was left
   unparsed. Both fails are `fail`, so neither can demote a veto or unsupport a
   claim another span supports.
   If any span supports and any span vetoes, the claim is `supported: false` and
   `reason` starts with `CONTRADICTED_BY_SPAN:`; `span_hash` is the vetoing
   span's hash. A supporting span plus a silent or failed span stays supported.
5. **No interface change.** `ClaimVerification` keeps its fields and the verifier
   keeps its name `deterministic-span-v1`. The verdict is carried in the existing
   `reason` string with a stable literal prefix, and tests assert the prefix, not
   the sentence.
6. **Prose overlap is computed after quantities are stripped.** A number is the
   quantity gate's business, so `stripQuantities()` removes `<number> <unit>`
   pairs before `tokens()` runs. Without it a two-word claim like `the culture
   reached 10 ng/mL` would fall below the overlap threshold and the quantity gate
   would never run (`A6` would read as "neutral").
7. **`ModelClaimVerifier` is untouched.** It keeps `firstSpan()` and its
   model-backed judgement; this decision governs the deterministic verifier only.

## Alternatives

- **Keep word overlap and add a numeric check on top of the same span.** That is
  what failed: `supports()` already ran on one span and had no quantity input.
  Adding the gate without `allSpans()` would still record a claim as supported
  while a second span contradicted it.
- **Support if any span agrees, ignore disagreeing spans.** Rejected. It is the
  current fabricated-evidence shape; a contradiction is evidence, not noise.
- **Let a span with no quantity veto.** Rejected, because a source page often
  states a claim in prose and omits the number; vetoing would demote honest
  claims. A quantity-free span is silent, and the claim is decided by spans that
  do state a quantity (B2).
- **Skip comparison for `°C`/`%`/`cfu` instead of vetoing across unit strings.**
  Rejected: "cannot compare" must not read as support. With both quantities
  parsed and no unparsed numeral on either side, `30 °C` against a legitimate
  `303.15 K` is `CONTRADICTED_BY_SPAN: UNIT_NOT_COMPARABLE` — the span
  **vetoes**, so the trade is a **false rejection** (a true equivalence is
  rejected) over a **false positive** (a wrong value passing because the units
  could not be read). The same reasoning is why `°C↔°F↔K` is left to a later
  card.
- **Fall back to the old word overlap when units are uncomparable.** Rejected;
  that is exactly the fallback A5b forbids, and it would make `UNIT_NOT_COMPARABLE`
  decorative.
- **Use a third-party unit library for ranges, word numbers (`ten ng/mL`) and
  interval arithmetic.** Out of scope: a new dependency, and the card is a
  verifier tightening, not a units rewrite. Whether a range can support a claim
  depends on which endpoints the extractor can read, and the spelling decides
  what is left unread: the extractor reads `<number><unit>` pairs, so compact
  `10–20 ng/mL` yields only `20 ng/mL`, while a readable endpoint that differs
  still vetoes.
  The comparison is narrower than "every parsed pair": a pair counts only when
  `normalizeQuantity` resolves its unit to the same base unit as the claim's
  (`comparable` at `packages/core/src/verifier-quantities.ts:91-105`, kept in
  `normalized` at `:129-133`); a counted pair whose value differs vetoes as
  `NUMERIC_MISMATCH` or `UNIT_MISMATCH`, and a pair that resolves to a different
  base unit is not counted either — it is only reached by the literal same-unit
  fallback below. So a claim of `10 ng/mL` or `15 ng/mL` against compact
  `10–20 ng/mL` is `NUMERIC_MISMATCH` (span says `20 ng/mL`), and a claim of
  `20 ng/mL` has no counted pair to contradict it. A pair whose unit does not
  resolve — the extractor reads `10 to` as
  value `10` with unit `to` — has a null base and is left out of the normalized
  comparison entirely, so `10 to 20 ng/mL` supports a claim of `20 ng/mL`: the
  `10 to` pair never reaches the comparison, it is not "compared and found
  equal". Only when the claim's quantity has no normalized match does the gate
  fall back to a literal same-unit compare, and otherwise return
  `UNIT_NOT_COMPARABLE` (`:150-163`). The compact form's
  `UNIT_NOT_COMPARABLE` for a `20 ng/mL` claim is a different check: the
  leftover bare `10` fails the span closed in the unparsed-numeral branch
  (`packages/core/src/verifier.ts:247-272`, `UNIT_NOT_COMPARABLE`, Decision 4's ordering), and a
  `fail` is not a veto. Spelled-out `10 ng/mL to 20 ng/mL` parses both
  endpoints, so one of them contradicts a claim at either endpoint. The rule
  is therefore neither "ranges fail closed" nor "one endpoint is read":
  counted pairs are compared and a differing one vetoes, a dropped pair does
  not speak, and an unread numeral fails the span closed only when no counted
  pair contradicted the claim (Decision 4, pinned by A13).
- **`10 mg/mL` versus `10 ug/mL`: `UNIT_MISMATCH` (A4) or `UNIT_NOT_COMPARABLE`
  (A5b)?** The issue lists both. Taken as `UNIT_MISMATCH`: both units normalize
  to `g/L`, so the gate *can* compare them and the difference is real; declaring
  them incomparable would call a decidable comparison undecidable. This
  resolution is stated here because the acceptance list contradicts itself.

## Consequences

- A claim whose span omits the number it states is now `unsupported`
  (`NUMERIC_MISSING_IN_SPAN`) instead of passing on words. This is the intended
  direction, and it is the one place an existing claim could flip in a corpus
  that has such spans. The checked-in fixtures have no such claim (one `verified`
  claim, whose span carries the same value; no multi-span claim anywhere under
  `data/`), so `data/fixtures/claim/valid.json` verifies unchanged.
- A numeral the extractor cannot read (a date such as `2026-12-01`, an en-dash
  range `10–20 ng/mL`, a factor `10-fold`, a bare number) fails its span closed
  when the gate has no parsed verdict for that span: no support and no veto, so
  it cannot neutralize a contradiction another span states. A span that also
  states a parsed quantity contradicting the claim still vetoes — an unread
  numeral does not demote a veto the gate already reached (Decision 4). One
  residual is measured rather than hidden: on the **claim** side the extractor
  reads the day of a date as a quantity (`on 2026-12-01 the culture reached
  10 ng/mL` yields `01 the` plus the real quantity), so a dated claim makes the
  unparsed check fire and the span fail closed instead of vetoing. That
  direction is fail-closed — it can demote, never fabricate support — and the
  extractor is a separate card, not this gate.
- Determinism is preserved: no model call, no clock read in the gate, no
  randomness. A fixed-seed property test (`mulberry32(162)`, 200 rounds) asserts
  equivalents support and orders of magnitude do not, and the same seed
  reproduces byte-identical output.
- The gate is narrow on purpose: two quantities in one sentence are compared
  positionally, so a claim and span that state the same two numbers in opposite
  order may mismatch. That is a false negative, accepted; ordering prose is not
  modelled.

## Risk and rollback

**Frozen path.** This change touches `packages/core/src/verifier.ts`, a frozen
path (`AGENTS.md:58-60`, `docs/code-standards.md:93`, `verifiers`), because a span can now
veto a claim that words alone used to support. It therefore requires the
repository owner's approval in addition to the PASS at the tip
(`docs/code-standards.md:64`, the `owner approval` rule); that approval is recorded as an
`Owner approval — <head sha> — by <signer> (delegated)` comment at the PR tip,
and no author or reviewer signs it. The `It is not a frozen path …` sentence on
`docs/code-standards.md` does not apply and is deliberately not used: the
file is the verifier. It does not touch the ledger, the gate engine or the
promotion rule, and it cannot manufacture support — no new acceptance invents a
span, and every veto cites the span hash it read.

Risk is a tighter accept set: a claim that used to pass on words alone can now
fail on a number the span does not carry. That is a false negative by design,
and the reason prefixes make it traceable. Rollback is one `revert` of this PR:
`verifier.ts` returns to `firstSpan()` word-overlap support, and
`verifier-quantities.ts` and the new tests are deleted. No schema change, no
migration, no data write, no `units.ts` change, no stored `status` recomputation,
and `pnpm check` is green after the revert.

## Reconsider when

- A vertical pack needs ranges or word numbers, or a real corpus shows
  `°C↔°F↔K` conversions the gate keeps demoting (that card needs its own red/green
  tests and an ADR).
- A source routinely states a number in prose that a span omits and the
  `NUMERIC_MISSING_IN_SPAN` demotions overwhelm the ledger.
- `ClaimVerification` gains a structured verdict field, at which point the
  `reason` prefix convention is retired rather than extended.
