# 0087 — An owner approval names the head it was given for

Status: accepted
Date: 2026-12-08
Card: #552

## The defect

`pr-lint` read the `- Owner approval: <comment id> at <ISO Z>` line as a shape. It
matched the pattern and never fetched the comment, so the line meant "a comment with
this id exists", not "the owner approved this commit".

That is weaker than the rule it stands for. `AGENTS.md` says a new commit voids a
verdict and ADR 0080 binds one to the head sha; `review-gate` enforces both for its
own verdicts. A T3 pull request could therefore be signed once, pushed to a new head,
and pass `pr-lint` again on the strength of the old signature.

The case is on record. On 2026-12-07, `#545` carried comment `7498211365`
(`HugoXK`, 22:31:31Z) whose text reads "Approval scope: this head only —
`48700e7b8a1815087ff42e5da93d20893965d647`". The branch then moved to
`cd7aa46e3feadbff9422e1beee6d3d41633250de` (commit 23:03:53Z). `pr-lint` passed at
`cd7aa46e` (run `47941865027`, 23:11:29Z; check run `147057166182`). The comment
never mentioned the head it was passing. The same head failed only once the line was
removed from the body — that is, the check was answering "is there a line", not
"did someone approve this".

## The rule

An `- Owner approval:` line is accepted when the comment it names exists **and its
text names the head sha**. Either a full 40-character sha or any prefix of at least
seven characters counts; a seven-character hex word that does not match the head does
not.

Three outcomes, each reported as itself so the failure is actionable:

| Case | Message |
|---|---|
| no `- Owner approval:` line | the existing T3 sentence, unchanged (ADR 0070) |
| the comment id does not exist | `the owner approval comment <id> does not exist` |
| the comment exists and does not name the head | `... does not name the head sha <sha>` |

An API error other than 404 propagates and fails the check. A rate limit must not
read as a missing approval, the same way it must not read as a missing ADR
(`pr_lint.NotFound` docstring).

## The one case that stays shape-only

`owner_approval_error` takes the head sha as an argument and returns `None` when it
is empty. That is not an escape hatch a pull request can use: the value comes from
`head.sha` in `GET /repos/{owner}/{repo}/pulls/{number}`, which the API always
returns. It exists because the frozen tests in `test_pr_lint.py` build a pull
request payload without a `head` key, and `test-integrity.sh` forbids editing a test
that exists on the base branch.

The consequence is recorded here rather than hidden: a payload with no head is
checked by shape alone. Making that path unreachable — deleting the fallback and
rewriting the frozen fixture — is a larger change than this card, and it would need
its own card.

## Why the citation in this ADR has no line numbers

Every file cited here is cited by symbol or by commit, not by `file.ts:NNN`.
`pr_lint.py` moved by 45 lines in this change, and three anchors in this repository
were invalidated by insertions in the same week. A citation that survives the change
that created it is worth more than a precise one that does not.

## What was run

- `python3 -m unittest discover -p "test_*.py"` on the patched tree with the three
  existing gate test files and the new one: `Ran 37 tests ... OK`.
- The same new test file against the unpatched `pr_lint.py`: `Ran 9 tests ...
  FAILED (failures=5)` — the red half.
