# 0103 — Span acquisition falls back to a verbatim whole-word match, and names the claim-side silence

- **Status:** proposed (lands with the change it describes)
- **Date:** 2026-12-10
- **Decision owner:** Latent Dev 3, reviewed by `HugoXK-bot`
- **Context:** #624 (found by `Latent Reviewer 1` on #602's tip `ee7cbdaf`)

## Context

`extractSupportingSpan` (`packages/core/src/source-acquisition.ts`) scores a
claim against fetched sentences by term overlap, and `words()` keeps only tokens
of three or more characters that are not stopwords. A claim whose text carries
no such token — `pH 7`, `n = 3`, a dose, a factor — therefore has an empty claim
token set, and the function returned `null` before any sentence was read.

The failure is silent, not fabricated: the claim stays `inferred`, so nothing is
asserted without a span. But the operator could not tell it apart from "the
source does not carry this claim". A short quantitative claim could never become
`verified` through `source fetch` even when the fetched bytes contained its exact
sentence, and the same `outcome: "unchanged"` / `reason: "no source span"` was
printed in both cases.

This is the acquisition half of the verifier. The judge (`claim-sources.ts`) and
the `verified` definition (`verifier.ts`) are frozen paths; this decision does
not touch either — the verifier still gets whatever span acquisition stores, and
a span it cannot support still leaves the claim where it was.

## Decision

1. `extractSupportingSpan` keeps the term-overlap scorer for a claim with at
   least one indexable token. When the token set is empty it falls back to a
   **verbatim, whole-word** search: the first sentence that contains the claim
   text as a substring bounded on both sides is the span. Each boundary is
   "not a letter or digit" plus a numeric-continuation clause, so a shorter
   value can never match inside a longer one. On the right, a decimal point or
   comma followed by a digit (`pH 7.4`, `pH 7,4`), or an en/em dash or hyphen
   followed by a digit (`n = 3–5`), ends the match. On the left the mirror
   applies: a digit followed by one of those separators immediately before the
   match also ends it, so `5 mg` does not match inside `3.5 mg` or `3,5 mg`,
   and a bare `5` does not match inside `n = 3–5` or `n = 3-5`. The match is
   case-insensitive and the returned text is the sentence itself, never a
   rewrite; it is windowed by `maxLength` like any other span. So `pH 7` matches
   inside `pH 7` but not inside `pH 70`, `pH 7.4`, `pH 7.40` or `n = 3–5`, and
   `5 mg` matches inside `5 mg` but not inside `3.5 mg`; a claim that only
   matches those longer values stores no span and reports
   `SOURCE_SPAN_UNSUPPORTED`.
2. A claim with no indexable token that matches no sentence still yields
   `null`, and `AcquireSourceResult` carries `span_refusal:
   "SOURCE_SPAN_UNSUPPORTED"` so the caller can say **why** the acquisition is
   span-less. `spanRefusalReason()` replaces the promoter's `no source span`
   only when that refusal is set; with no refusal the promoter's reason is
   returned untouched.
3. `latent source fetch` prints that composed reason, so the two silences carry
   different strings: `SOURCE_SPAN_UNSUPPORTED: the claim text has no key term
   of three or more characters …` versus `no source span` (and versus
   `span does not support the claim`).
4. `words()`, `STOPWORDS`, the verifier, the promotion rule and the schema are
   byte-identical. The three-character threshold stays: it is right for ordinary
   prose, and changing it would widen every claim's token set — a different
   decision with its own blast radius.

## Alternatives

1. **Lower the token threshold to one character.** Rejected: it would make
   `a`, `7`, `n` key terms for every claim, change the overlap score of ordinary
   claims, and move the verifier's behaviour without an owner decision. The
   defect is a missing fallback, not a wrong threshold.
2. **Always search verbatim first, then score.** Rejected: it would let a claim
   sentence that appears verbatim but is about another subject win over a
   sentence that shares the claim's terms, and it changes span selection for
   every claim — a much larger diff than the defect.
3. **Report the refusal only in the CLI, without a core code.** Rejected: the
   decision of *why* there is no span is made where the claim and the bytes are
   both visible (core). A CLI-only string cannot be tested without a store, and
   another caller (the server) would keep printing the conflated reason.
4. **Return the refusal as a thrown `SourceAcquisitionError`.** Rejected: a
   span-less attach is still a successful acquisition — the source is attached,
   the snapshot is stored, only the promotion is unchanged. Throwing would
   discard a source that is legitimately held.

## Consequences

- A short-token claim whose sentence is verbatim in the fetched content now
  stores that sentence; the verifier still scores it neutrally (its own token
  set is empty too), so the claim can remain `inferred`. The evidence is
  attached and visible instead of absent — "verified" is not claimed.
- A short-token claim with no verbatim sentence now reports
  `SOURCE_SPAN_UNSUPPORTED` instead of the generic silence. The two cases are
  distinguishable in the JSON and in the exit path's reason.
- Only claims with an empty token set (short tokens or stopwords only) take the
  new path; every other claim's span selection is unchanged, and the existing
  suite (`packages/core/test/source-acquisition.test.ts`) stays green without
  edits.
- A short-token claim is matched case-insensitively but verbatim otherwise: a
  paraphrase still yields no span, and a hyphenated or re-spaced variant is not
  matched. That is deliberate — a fuzzy match would be a new verifier, not a
  fallback.

## Risk and rollback

Risk: a short-token claim (for example `pH 7`) now attaches a span where it
attached none before. The span is evidence text, not a verification: the frozen
judge decides promotion, and for these claims it stays `unchanged`. The verifier
is not shown anything it was not shown before in a different shape — it is shown
a span whose token set is also empty.

Rollback: revert the two hunks in `source-acquisition.ts` (`verbatimShortTokenSpan`
plus the `claimTokens.size === 0` branch) and the CLI's `spanRefusalReason`
call. The result field is additive; removing it leaves every other caller
compiling, and no schema or store row depends on it.

## Reconsider when

- A vertical routinely makes claims whose numeric content the verifier's
  quantity gate can compare (`extractQuantities`): then the refusal should stop
  being "cannot be indexed" and become "the quantity could not be compared",
  which is a different code and a different change.
- The claim token threshold is reconsidered for other reasons — that decision
  supersedes alternative 1 here.
- A caller other than the CLI needs the refusal code in its output; the field is
  already in the core result, so this ADR does not need to be reopened for it.

## Tier

T2 (`risk:T2` label, and the diff is the acquisition half of the verifier
path). Per `AGENTS.md`, a T2 change merges with green CI plus a PASS at the tip
plus this ADR; the promotion rule, the verifier and the schema are untouched, so
no owner approval beyond the ADR review is required.

## Verification

Red first, on `main` `54366b76` (the tests are new; the code path is the defect):

- `extractSupportingSpan("… The buffer was held at pH 7 for an hour.", "pH 7")`
  returned `null`;
- `acquireSource` for a `pH 7` claim returned `span: null` and no `span_refusal`;
- both new tests failed (`# tests 14 / # pass 11 / # fail 3`).

Green at this head: `# tests 14 / # pass 14 / # fail 0` for
`packages/core/test/source-acquisition.test.ts`, plus `pnpm check` across the
workspace.

`Ran:` `node --import tsx --test packages/core/test/source-acquisition.test.ts`
(red then green, logs in the PR) and `pnpm check`. `Not run:` no live adapter
fetch; the fixture adapter is the reproduction vehicle the card named.
