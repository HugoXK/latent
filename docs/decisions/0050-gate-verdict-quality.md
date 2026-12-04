# 0050 — The gate reads the PASS body, not only its state

- Status: accepted
- Date: 2026-12-04
- Decision owner: Latent Dev Lead, on the maintainers' rule that a PASS is the approval
- Context issue: #386 (post-merge audit of #375)

## Context

`review_gate.py` asked one question: is there a PASS from the configured reviewer
at the head SHA? On `#375` it answered correctly — review `6192538221` was
`APPROVED` at `a1fc19e6` — and the pull request merged at 1330 lines with a
verdict that had no `Diff review:`, no `file:line`, no command after `Ran:` and
no `Addressed:` for the `CHANGES_REQUESTED` that came before it. The rule that
would have caught this existed, but only in `/home/xuke/work/teams/bin/check-verdict.sh`,
outside the repository and outside CI, and it ran 50 s after the merge.

## Decision

`verdict_quality_problems(body, changed_lines, after_changes_requested)` becomes
part of the gate, and `newest_verdict` refuses a PASS whose body fails it:

1. a `Diff review:` section;
2. at least two distinct `file:line` references under that section — the same
   reference twice counts once;
3. a backticked command after `Ran:`;
4. `Addressed:` when a `CHANGES_REQUESTED` from the same reviewer predates the
   PASS;
5. a `## Split` note when the diff exceeds 800 effective lines.

All three verdict channels (review state, review body, issue comment, commit
comment) carry their body to this check, so an `APPROVED` review with an empty
body — a bare Approve click — is no longer a PASS.

## Alternatives

- Keep the rule outside the repository in `check-verdict.sh`. Rejected: it runs
  after the merge and on a developer's machine, so it observes the outcome
  instead of deciding it, which is exactly what `#375` demonstrated.
- Ask reviewers to be more careful. Rejected: the gate exists because care is not
  a mechanism. `#375` was reviewed by the same reviewer that writes good verdicts.
- Require a minimum verdict length. Rejected: length is the cheapest thing to pad,
  and an 820-character verdict is already long enough to read as a review.

## Consequences

- A PASS now says what was read and what was run; the check-run summary names the
  missing piece, so the reviewer sees the reason where the verdict is published.
- `test_review_gate.py` pinned the old behaviour: `test_explicit_approval_passes_code`
  built an `APPROVED` review with no body and expected `True`. That expectation is
  corrected to carry the evidence body a real PASS has, and
  `test_an_approval_with_an_empty_body_blocks` pins the hole the old case left.
  The file is registered in `.github/agent/test-corrections.txt` for this card,
  because a base gate test cannot be edited any other way and the correction is
  what declares the difference.
- The size rule is mechanical, not a judgement: past 800 lines the reviewer must
  write `## Split` and either point at the other half or say the slice is
  unsplittable. It does not decide whether the split was good.
- A verdict that is thin *and* correct is still refused. That is the intent: the
  cost of a thin PASS is paid by the reviewer writing two lines, not by the next
  reader reconstructing what was reviewed.

## Risk and rollback

A PASS that is thin but correct now fails, so a merge can stall on a reviewer's
wording rather than on the code. Rollback is `git revert` of the commit that wires
`verdict_quality_problems` into `newest_verdict`: the function and its tests can
stay without changing what the gate accepts.

## Reconsider when

A reviewer PASS is refused for a rule this ADR invented rather than one of the five
listed — that would mean the rule outgrew its evidence — or when the gate has run
long enough to show the size ceiling blocking a slice that could not be split.
