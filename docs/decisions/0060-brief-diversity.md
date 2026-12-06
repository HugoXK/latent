# 0060 — Diversity is a set-level near-duplicate gate on the variants a brief is compiled from

- Status: proposed (T2: schema + this record + fixtures; a PASS at the tip is the gate)
- Date: 2026-12-06
- Decision owner: Latent Product (the anti-homogenisation principle), implemented by Latent Dev 1
- Context issue: #195

## Context

A reconstructor returns three hypotheses labelled `conservative`, `ambitious` and
`cross_domain`. Nothing compared them, so restatements of one sentence passed as a
choice: the labels differed, the content did not. The brief then presented one
option three times, and a person reading it could not tell.

The card asks for a pairwise distance, a floor for the set, and diversity in the
brief; the Product review removed the "or warn" alternative, so no warning branch
exists.

## Decision

The gate is a deterministic **lexical/structural near-duplicate detector**, not a
semantic similarity measure. It compares the normalised content tokens of two
statements and, when both sides carry them, three structural fields:

- Tokens are lowercased alphanumeric runs with stop words and tokens shorter than
  three characters removed. Similarity is the mean of the token-set Jaccard index
  and the overlap coefficient, so a near-copy that adds or drops a few words is
  still close. `variantDistance(a, b)` is `1 - similarity` in `[0, 1]`.
- When both variants carry `mechanism`, `interface` or `readout`, agreement on
  those fields contributes `0.4` of the similarity; text contributes `0.6`. The
  structural share is measured over the fields both sides carry, so a pair that
  shares one field and agrees on it is a duplicate (`0`), while a pair that
  shares one field and differs on it stays at `0.4` and is not refused. A
  hypothesis supplies only a statement, so a brief is scored on text; the
  structural half exists for replay candidates, which do carry the fields.
- Two statements whose tokens are all short or stop words (`Use AI`, `Use ML`)
  compare as trimmed text, so they are not duplicates unless the text is equal.

`setDiversity` is the smallest pairwise distance: one collapsed pair is enough to
make a three-variant set useless. The default floor is `0.25`
(`LATENT_DIVERSITY_FLOOR` overrides it; a malformed value falls back to the
default rather than to `0`, because a typo must not disable a gate).
`setDiversity < 0.05` is `DUPLICATE_VARIANTS`, a separate code because "same
sentence three times" and "near-copies too alike" are different defects.

`compileBrief` computes `diversity: {score, floor, pass}` and writes it into the
brief; below the floor it throws `DIVERSITY_TOO_LOW` and returns no brief.
`develop` runs the same assertion before the idea is written, and
`POST /v1/ideas` answers `422` with the code, score and floor.

`data/schemas/brief.schema.json` gains an optional `diversity` object
(`score`/`floor` in `0..1`, `pass` boolean, all three required when the object is
present). Top-level `required` is unchanged and `schema_version` is not bumped.

## What the gate refuses, and what it does not

It refuses **byte-level repeats** and **near-copy restatements**: the same
statement with punctuation, stop-word, word-order or one-content-word changes
still shares almost every content token, so its distance falls below the floor
(or reaches `0` for an exact duplicate). The tests pin both halves:
`packages/core/test/diversity.test.ts` refuses a one-word-swap trio at
`0.22619047619047616 < 0.25` (`DIVERSITY_TOO_LOW`) and a punctuation/word-order
restatement at `0` (`DUPLICATE_VARIANTS`).

It deliberately **accepts two different mechanisms aimed at the same outcome**:
the outcome is what the brief is choosing between, and a lexical metric cannot
and should not call those proposals identical. It also accepts semantic
paraphrases whose content vocabulary is replaced, because that is outside this
detector's scope.

The measured boundary is the reviewer's genuine paraphrase trio
(`6204490942`):

```
"Detect lead in soil with a whole-cell reporter."
"Sense soil lead contamination using a bacterial biosensor."
"Report soil lead levels via an engineered microbial strain."
=> {score: 0.7333333333333334, floor: 0.25, pass: true}
```

Those three sentences share only `soil` and `lead`; the action and mechanism
vocabulary is replaced, so lexical similarity is `0.2666666666666666` and the
smallest pairwise distance is `0.7333333333333334` — far above the floor, so the
gate does not fire. That is a documented non-goal, not a missed case:
**semantic paraphrase detection without shared vocabulary is follow-up work**,
requiring its own decision record, an offline/deterministic design consistent
with the card, and its own calibration. This record does not claim it.

## Migration

Additive and optional: no backfill, no rewrite, no version bump. A brief written
before the field existed still validates — `data/fixtures/brief/valid.json` is
exactly such a brief, and `packages/core/test/fixtures.test.ts` asserts it
validates without a `diversity` key. A stored brief without `diversity` is read
as "not measured", not as "passed".

An **idea** stored before the gate existed is legal old data and is not rewritten:
it stays readable and stays in the state it was in. It is no longer compilable,
and both compile paths say so by name instead of answering an internal error:
`POST /v1/ideas/{id}/brief` answers `422` with the gate's code, score and floor,
and `latent brief` exits `3` with `DIVERSITY_BLOCKED` and
`details.diversity_code` (plus `score` and `floor`). `LATENT_DIVERSITY_FLOOR=0` is
the one-off pass for an operator who must compile the old row; the durable answer
is a new idea with distinct variants. Nothing is migrated automatically.

## Alternatives

- **Embedding distance.** Rejected: the card rules it out (offline, deterministic)
  and it would add a model dependency to a pure function. Semantic paraphrase is
  left as follow-up rather than smuggled into this metric.
- **Stretch the lexical floor until the paraphrase trio fails.** Rejected: the
  trio scores `0.733`, and a floor near it would also refuse genuinely distinct
  proposals; the metric cannot separate paraphrase from distinct vocabulary by
  construction.
- **Warn instead of refusing.** Rejected by the Product review: a warning on a
  compiled brief is read once, and the collapsed choice stays in the document.
- **Drop arbitrated or low pairs from the average.** Rejected: averaging hides the
  collapsed pair that motivated the card.
- **Reject only exact duplicates.** Rejected: near-copies (punctuation, word
  order, one swapped content word) are the failure mode the gate can detect, and
  `0.05` exists only to give byte-level repeats their own code.

## Consequences

- A reconstructor that returns byte-level repeats or near-copy restatements now
  fails `develop` with `422` (`DUPLICATE_VARIANTS` or `DIVERSITY_TOO_LOW`)
  instead of storing an idea with a dead choice.
- A reconstructor that returns genuine paraphrases with no shared vocabulary
  still passes; the brief records `diversity.pass: true`, which means "not a
  lexical near-duplicate", not "semantically diverse". The name of the field and
  this record must not be read as the stronger claim.
- The floor is a product knob, not a constant: `LATENT_DIVERSITY_FLOOR` moves it
  without a deploy. It does not turn this into a semantic detector.
- A single hypothesis still compiles: one option is a scope problem, not a
  diversity failure, so the score is `1` and the gate passes.

## Risk and rollback

The change is additive: one optional schema field, one pure metric, two
assertions and a server branch. Reverting the commit removes the gate and the
field; briefs already carrying `diversity` remain valid because the property is
optional, and no data migration is involved. The risk is a false sense of
coverage if the gate is described as paraphrase detection; this record and the
field name are the mitigation.

## Reconsider when

A product requirement names semantic paraphrase as a failure mode, or a
deterministic lexical rule can be shown to separate the measured trio from
distinct proposals without raising the floor past genuinely different answers.
Either trigger needs a new decision record and a new calibration; it does not
change this gate silently.
