# 0059 — Diversity is a set-level gate on the variants a brief is compiled from

- Status: proposed (T2: schema + this record + fixtures; a PASS at the tip is the gate)
- Date: 2026-12-05
- Decision owner: Latent Product (the anti-homogenisation principle), implemented by Latent Dev 1
- Context issue: #195

## Context

A reconstructor returns three hypotheses labelled `conservative`, `ambitious` and
`cross_domain`. Nothing compared them, so three restatements of one sentence
passed as a choice: the labels differed, the content did not. The brief then
presented one option three times, and a person reading it could not tell.

The card asks for a pairwise distance, a floor for the set, and diversity in the
brief; the Product review removed the "or warn" alternative, so no warning branch
exists.

## Decision

- `variantDistance(a, b)` in `packages/core/src/diversity.ts` returns `1 -
  similarity` in `[0, 1]`: `0` for the same proposal, `1` for no shared content.
  Similarity is the content-token Jaccard and overlap coefficient (`0.6`) plus, when both sides
  carry `mechanism`/`interface`/`readout`, the share of those fields that agree
  (`0.4`). A hypothesis supplies only the statement, so for a brief it is text
  only; the structural half exists for replay candidates, which do carry them.
  Two statements whose tokens are all short or stop words (`Use AI`, `Use ML`)
  compare as trimmed text, so they are not duplicates unless the text is equal.
- `setDiversity` is the smallest pairwise distance. One collapsed pair is enough
  to make a three-variant set useless, so the minimum is the set's score.
- The default floor is `0.25` (`LATENT_DIVERSITY_FLOOR` overrides it; a malformed
  value falls back to the default rather than to `0`, because a typo must not
  disable a gate). `setDiversity < 0.05` is `DUPLICATE_VARIANTS` — a different
  defect from "too alike", and a caller can tell them apart.
- `compileBrief` computes `diversity: {score, floor, pass}` and writes it into the
  brief; when the score is below the floor it throws `DIVERSITY_TOO_LOW` and
  returns no brief at all. `develop` runs the same assertion before the idea is
  written, and `POST /v1/ideas` answers `422` with the code, score and floor.
- `data/schemas/brief.schema.json` gains an optional `diversity` object
  (`score`/`floor` in `0..1`, `pass` boolean, all three required when the object
  is present). Top-level `required` is unchanged and `schema_version` is not
  bumped.

## Migration

Additive and optional: no backfill, no rewrite, no version bump. A brief written
before the field existed still validates — `data/fixtures/brief/valid.json` is
exactly such a brief, and `packages/core/test/fixtures.test.ts` asserts it
validates without a `diversity` key. A stored brief without `diversity` is read
as "not measured", not as "passed".

## Alternatives

- **Embedding distance.** Rejected: the card rules it out (offline, deterministic)
  and it would add a model dependency to a pure function.
- **Warn instead of refusing.** Rejected by the Product review: a warning on a
  compiled brief is read once, and the collapsed choice stays in the document.
- **Drop arbitrated or low pairs from the average.** Rejected: averaging hides the
  collapsed pair that motivated the card.
- **Reject only exact duplicates.** Rejected: two paraphrases of one sentence are
  the failure mode the card names; `0.05` exists for byte-level repeats, not as
  the whole gate.

## Consequences

- A reconstructor that returns synonyms now fails `develop` with `422
  DIVERSITY_TOO_LOW` instead of storing an idea with a dead choice.
- The floor is a product knob, not a constant: `LATENT_DIVERSITY_FLOOR` moves it
  without a deploy.
- A single hypothesis still compiles: one option is a scope problem, not a
  diversity failure, so the score is `1` and the gate passes.
