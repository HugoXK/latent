# Lessons

Dated, open constraints. A lesson stays open until a decision or a test closes it.
Do not delete a lesson; mark it closed with the reason.

## 2026-11-25 — Generation is commoditised

Any model can produce twenty ideas. The defensible part is the ledger, the gates,
the compiler and the memory. **Constraint:** no feature may be justified by "the
model writes better text".

## 2026-11-25 — Novelty is not value

LLM ideas are often judged more novel but less feasible. A surprising idea that
cannot be built is a liability. **Constraint:** every gate names a falsifier and a
fallback; feasibility is not optional.

## 2026-11-25 — Diversity collapses at the set level

LLM product ideas are less novel per idea and less diverse per set. A prompt that
says "be diverse" is not enough. **Constraint:** the reconstruction always produces
variants (conservative / ambitious / cross-domain) and runs an adversarial critic.

## 2026-11-25 — Reconstruction from fragments is hard

A blind benchmark recovers a true research idea from a pre-publication bibliography
only ~3–15% of the time. **Constraint:** never promise precise reconstruction. Show
1–3 hypotheses, an assumption ledger and a confidence.

## 2026-11-25 — Under-specification is the real gap

A novel idea can be too vague to implement. Codification readiness is a separate
capability. **Constraint:** the compiler is a first-class product; a brief that a
coding agent cannot act on is not done.

## 2026-11-25 — Evaluation is hard and human

Experts disagree substantially on idea quality. **Constraint:** use panels and
pairwise comparison; report disagreement; do not ship a single judge as truth.

## 2026-11-25 — The artifact is the unit

Fledge's lesson: optimise for the artifact a reviewer needs (one PR), not the demo.
For Latent the artifact is one brief or spec, with its provenance. **Constraint:**
no feature ships without a named artifact and a validator.

## 2026-11-30 — A merged gate test is immutable; its fixtures are not a census

`gate-tests.sh:15` runs `test-integrity.sh` before every gate-test run, and
`test-integrity.sh:16-20` fails any pull request whose head differs from the base
at a `test_*.py` — a one-character correction included. So a gate test freezes the
moment it merges, even when it is demonstrably incomplete:
`.github/scripts/test_written_by_contract.py:52-58` (`WRITTEN_BY_SEEN`) has no `"Latent Dev 2"` entry
while merged PR bodies carry at least four bare `Written-by: Latent Dev 2` lines
(`#233` 04:30:09Z, `#235` 05:06:08Z, `#245` 07:40:52Z, `#255` 08:24:47Z) and eight
decorated ones (`(Developer)` in `#99 #110 #114 #122 #142 #144 #147`, `(HugoXK)` in
`#261`), and adding the value is the change that makes the PR red. The population
moves while it is being counted: `#255` opened at 08:02:55Z and its body was edited
at 08:05:50Z. The census is not recoverable from the tree either: at `a6745e6f`,
`main`'s 85 commit messages carry 6 `Written-by:` lines, while the tuple's own
docstring counts 33 occurrences across merged pull requests on 2026-11-30 — the
complete source is the GitHub PR API, which a gate test may not call, and a
checked-in copy would be the same unregenerable list one level down.
The ruling on attribution itself is `docs/decisions/0026-review-policy-authors.md:47-56` (`not validated`);
the tuple is "not validated", not "fixed here". **Constraint:** do not read a
gate-test fixture as an exhaustive census, and do not put a completeness claim on a
tuple you cannot regenerate — a correction belongs in a later base, never in the PR
that needs it.
