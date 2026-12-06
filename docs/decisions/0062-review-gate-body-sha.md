# 0062 — The gate reads the sha a PASS names, not the review object's `commit_id`

- Status: accepted
- Date: 2026-12-06
- Decision owner: Latent Dev Lead, on the maintainers' rule that a PASS names its tree
- Context issue: #429 (exhibit 6, the `#421` case file)

## Context

`review_gate.py` decided whether a PASS covered the head by comparing
`review.commit_id` with the head SHA. GitHub moves that field when the branch
moves: review `6200332609` on `#421` was submitted at `061df88e…`, the head later
became `7838edd5…`, and the API then reported `state=APPROVED`,
`commit_id=7838edd5…`, `original_commit_id=null` on the same object whose body
still said `Verdict: PASS at 061df88e…`. The gate read the moved field and
accepted a verdict for a tree the reviewer never read.
`teams/bin/check-verdict.sh` read the body and refused the same object, so the
two deciders disagreed and the in-repository one was the wrong one.

ADR [0050](0050-gate-verdict-quality.md) made the gate read the PASS body for
quality; it still trusted `commit_id` for coverage. This record closes that gap.

## Decision

An `APPROVED` review counts only when its body names a `Verdict: PASS at <sha>`
and that sha is a prefix of the current head:

1. the sha is matched case-insensitively, at any indentation, as 7–40 hex digits
   in either accepted form — `Verdict: PASS at <sha>` or
   `## Review — PASS at <sha>` (`APPROVAL_SHA_RE`) — and comparison is a prefix
   match on the head; `docs/review.md` names both forms;
2. `commit_id` is no longer evidence for an `APPROVED` review — a body naming a
   stale sha is refused even when `commit_id == head` (the `#421` shape);
3. an `APPROVED` body with no parseable sha is refused, and the refusal names the
   review object id, its `commit_id`, the sha the body names (or `none`) and the
   head, so the next reader can tell a stale verdict from a malformed one;
4. `CHANGES_REQUESTED` and `COMMENTED` channels keep their existing semantics —
   this record changes coverage of an approval, not the vocabulary or priority of
   verdicts, and `ci-ok`/`pr-lint` are untouched.

Because GitHub serves the moved `commit_id`, a PR that changes this workflow
cannot rely on its own gate: the gate runs from the base ref. The fixture
(`.github/scripts/test_review_gate.py`, the `#421` shape twice — stale sha then
head sha) is the proof on the branch, and the change takes effect for later PRs
once merged.

## Alternatives

- Compare `commit_id` with `original_commit_id`. Rejected: the API reports
  `original_commit_id=null` on the exhibit, so there is nothing to compare.
- Parse the sha only from the check-run summary. Rejected: that trusts the
  publisher of the check rather than the reviewer's own words, and a botched
  publish would erase the evidence.
- Require the reviewer to re-approve after every push. That is the intended
  behaviour, not an alternative: a new commit already voids a PASS; the defect
  was that a moved field made an old approval look new.

## Consequences

- A reviewer who approves with a bare click, or with a body that does not name
  the sha, blocks the PR. ADR 0050 already required a body with `Diff review:`;
  this adds the sha line.
- `test_an_approval_with_an_empty_body_blocks` now sees the refusal message
  instead of the quality message; the edit is registered in
  `.github/agent/test-corrections.txt` with this ADR and `#429`, per
  `.github/scripts/test-integrity.sh`.
- The check-run and the `check-verdict.sh` reading now agree on the same object,
  which is the property the `#421` case file asked for.

## Risk and rollback

T3: `.github/workflows/review-gate.yml` is the CI implementation of the frozen
gate engine. The change is one predicate and its fixture; rollback is a revert of
this commit, which returns the gate to trusting `commit_id` and re-opens the
`#421` hole. No stored verdict is rewritten.

## Reconsider when

- GitHub stops moving `commit_id` on new pushes (check `original_commit_id` on a
  fresh review before relying on it) — then the body sha is redundant, not wrong.
- A third verdict prefix appears in review bodies; `docs/review.md` and
  `APPROVAL_SHA_RE` move together, as they did here for the heading form.
