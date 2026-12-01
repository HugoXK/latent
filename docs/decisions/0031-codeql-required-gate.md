# 0031 — A new CodeQL high/error alert fails `ci-ok` through a `codeql-required` job

- Status: accepted — merged as `05bb1a284b13c6dc5d43766e3dd0de93222809f7` at
  2026-12-01T04:03:34Z at head `606d2f26e854511722d44ed1cfa5098540211195`. The T2
  gate reads green CI, the PASS at that tip (review `6124871814`,
  2026-12-01T03:59:05Z), and this ADR
- Date: 2026-12-01
- Context issue: #271
- Risk tier: **T2**. It changes the required-check aggregator and adds a gate job;
  it does not touch the ledger, a verifier, the gate engine, the promotion rule or
  a schema, so no owner approval and no migration are required. Chief re-tiered
  this PR T3 at 03:06Z and reversed that call at 03:28Z; the tier follows the diff
  and the touched paths.

## Context

`main` requires exactly `ci-ok`, `pr-lint` and `review-gate`. The CodeQL analysis
runs in its own workflow, so its result never reaches `ci-ok`; on the unmerged
head of #269 (`69da486abb515475f8a0b0dfc937850e0f40871c`) the `CodeQL` check-run was
`failure` (`2 new alerts including 2 high severity`) while the `codeql` job and the
whole workflow run were `success`, and `ci-ok` was green. The merged head of #269
(`8866291cc7f41ec27ee387001883be4c7fd7d16b`) was `success`; the run level never
carried the verdict either way. A pull request that introduces a high-severity
alert could therefore merge.

The existing aggregate could not be extended safely as written. It names its
inputs twice — once in `needs:` and once in three `env:` lines — and its `run:`
tests only those variables. Deleting a job from both places leaves an aggregate
that has never heard of the job and still passes. Adding `codeql-required` to that
shape would inherit the same hole.

A second constraint: the `codeql` workflow is separate, so `needs:` cannot depend
on it. Reading the workflow run's `conclusion` is not a substitute: on #269 it was
`success`. The signal that carried the finding is the `CodeQL` check-run attached
to the head sha.

## Decision

1. **A fixed list replaces the `env:` lines.** `.github/scripts/ci_ok.py` names
   `REQUIRED_JOBS = ("spec", "node", "gate-tests", "codeql-required")` and
   evaluates the whole `needs` object passed as `toJSON(needs)`. A job that is
   missing from `needs`, `skipped`, or not `success` fails the aggregate with a
   named line. The `ci-ok` job keeps its name (branch protection requires that
   context) and its `needs:` must equal `REQUIRED_JOBS`; `test_ci_ok.py` asserts
   the equality, so deleting a job from the workflow turns the gate-tests job red.
2. **A `codeql-required` job reads the check-run, not the run.** The job checks out
   the base branch (the PR's `base.sha`), runs the base copy of
   `.github/scripts/codeql_required.py` against the GitHub API, and polls the head
   sha's check-runs for at most ten minutes. The newest completed `CodeQL` check-run
   (highest `id`) must be `success`; while a newer analysis for the same sha has not
   completed, an older success is stale and the job keeps polling until the
   deadline. `failure` or any other conclusion fails; an absent check-run at the
   deadline fails; an API error fails closed. Only a check-run created by the
   GitHub Advanced Security app counts; a same-named run from another app, or one
   with no app, is ignored. Non-pull-request events (`push`, `schedule`,
   `workflow_dispatch`) return 0 with a printed reason, because the analysis is a property of a PR head.
3. **The judgement code comes from the base branch.** Both jobs prefer
   `base/.github/scripts/*.py`; while `base/.github/scripts/<file>` does not exist
   at the pull request's `base.sha` — any PR whose base commit predates this merge,
   however long that branch lives — the job falls back to the head copy and prints
   `bootstrap:`. This mirrors `gate-tests.sh`: a pull request may edit its own
   copy, but after the merge it is judged by the base copy.
4. **The publisher's list follows through a second tuple.** `ci_ok_publish.py`
   keeps `REQUIRED_JOBS = ("spec", "node", "gate-tests")` and evaluates the run
   against `ALL_REQUIRED_JOBS = REQUIRED_JOBS + ("codeql-required",)`, so switching
   protection to `ci-ok-published` later cannot silently drop this gate. The two
   tuples exist because `test-integrity.sh` freezes the base copy of
   `test_ci_ok_publish.py`, whose `test_the_exact_success_set_passes` pins the
   three-job success set; folding the fourth name into `REQUIRED_JOBS` would turn
   that frozen test red, so it needs an explicit unfreeze (and a follow-up card)
   first.

## Alternatives

- **Add `codeql` as a `needs:` job.** Impossible: cross-workflow `needs:` is not
  supported, and a second analysis inside `ci.yml` would double the scan.
- **Read the CodeQL workflow run.** Rejected by measurement: run and job were
  `success` on #269 while the check-run was `failure`; the run level does not carry
  the alert verdict.
- **Keep the `env:`-based aggregate and add one line.** Rejected: it leaves the
  "delete the job from `needs` and `env:`" hole that motivates the card.
- **Skip CodeQL for docs-only PRs.** Rejected: `codeql.yml` has no `paths` filter,
  so every PR is analysed; a skip channel would be a bypass surface.

## Consequences

- A PR that introduces a new CodeQL high/error alert now fails `ci-ok`, even when
  the `codeql` workflow run itself was `success`.
- A newer completed `CodeQL` check-run supersedes an earlier conclusion for the
  same sha; that is what a re-run after a fix means. If a second analysis category
  (another language) is ever added, the gate must require every completed run to
  be `success`; taking the newest would let one category mask another (follow-up,
  not this PR).
- `ci-ok` runs two checkouts and a Python script instead of three inline shell
  comparisons; the extra cost is a few seconds per run.
- The aggregator's knowledge lives in one tuple, and the workflow-drift test keeps
  `ci-ok.needs` equal to it. A future job must be added to both, and `test_ci_ok.py`
  will say so.
- Bootstrap is visible in the log; the first PR that introduces the scripts is
  judged by the head copy, which is inherent to introducing a gate. From the next
  PR on, the base copy wins.

## Risk and rollback

The failure direction is closed on every branch that matters: absent, incomplete,
`skipped`, failed and API-error all fail. The one accepted residual is the
bootstrap PR itself (head copy), which is the same trade `gate-tests.sh` already
makes and which cannot be avoided without a prior merge. Rollback is one commit:
restore the previous `ci-ok` job and remove `codeql_required.py`; the required
context name does not change, so branch protection needs no edit.

## Reconsider when

- The `CodeQL` check-run name or category changes (it is matched exactly).
- Branch protection starts requiring `ci-ok-published`, at which point the
  publisher's list becomes the authority and this ADR should say so.
- A second analysis is added to `ci.yml`; then `needs:` can replace the API poll.
