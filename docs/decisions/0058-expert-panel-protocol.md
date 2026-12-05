# 0058 — Expert agreement is measured on a blind panel over non-illustrative cases

- Status: proposed (docs-only; the protocol binds once a panel run records it)
- Date: 2026-12-05
- Decision owner: Latent Product (exit criterion), implemented by Latent Dev 1
- Context issue: #192

## Context

The v0.3 exit criterion is "experts agree", but the repository had four
illustrative replay fixtures and no protocol, so the only measurable number was
the harness agreeing with itself. `#192` asks for 20 de-identified cases, a
reproducible blind protocol and a report with disagreement and a confidence
interval. ADR 0057 was taken meanwhile by the local-transcription record, so the
spec contract this record once deferred to is `0059`.

Two facts constrain the decision. First, the replay suite already runs in one
command: `latent eval replay --cases <dir>` walks the directory, refuses a
broken case instead of skipping it, and exits non-zero when a case fails. The
card names that command `--suite`; the shipped spelling is `--cases` and this
record keeps the shipped one. Second, an illustrative fixture has no historical
outcome, so agreement over illustrative cases cannot support the exit criterion.

## Decision

Agreement is measured by a blind two-reviewer panel over replay cases with
`metadata.illustrative: false`, using the protocol in `docs/eval/expert-panel.md`:

- reviewers see the statement, constraints and candidate statements only — never
  `gate_labels`, `collisions` or `outcome`, and never the fixture file;
- the presented order comes from a seed recorded before scoring;
- a five-level rubric with one required sentence per score, collapsed to the
  binary `advance`/`stop` decision for agreement;
- a disagreement (different decision, or levels two or more apart) is arbitrated
  by a third blind reviewer and is listed, never averaged away;
- agreement is `matching / scored` with a Wilson 95 % interval.

## Alternatives

- **Score the four illustrative cases and call it a panel.** Rejected: they have
  no outcome, so a high number would measure taste, not calibration, and the
  card's exit criterion would be met on fabricated ground.
- **Average levels instead of comparing decisions.** Rejected: a 3 and a 5
  average to 4, which reads as agreement while one reviewer would stop and the
  other would fund.
- **Drop arbitrated cases from the denominator.** Rejected: that reports the
  agreement the panel did not have; the hard cases are the signal.
- **Ship the 20-case corpus from reconstructed, unlabelled projects.** Rejected
  for now: `metadata.illustrative: false` is a claim that the case is historical,
  and a reconstruction would make that claim false. Until the corpus is sourced
  from public iGEM/registry pages with `owner`, `license`, `temporal_cutoff` and
  `source_grade` recorded, the suite stays at its illustrative fixtures.

## Consequences

- The protocol is reproducible today; the panel run, the interviews and any real
  agreement rate are external work and stay `Not run:`.
- The remaining halves of `#192` are the sourced 16 fixtures and the
  machine-readable `latent eval report`; this record does not claim either.
- A future report must cite this record and print the interval, not only the
  percentage.
