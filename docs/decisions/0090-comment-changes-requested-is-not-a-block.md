# 0090 — A block is a `CHANGES_REQUESTED` review, not a comment verdict

- Status: accepted
- Date: 2026-12-08
- Issue: #479
- Risk: T3 (gate engine, frozen path; owner approval required)

## Context

ADR 0078 (#278) makes a `CHANGES_REQUESTED` review at the head a block that two
records retire: the newest PASS names the review object in `Supersedes:`, and a
human records `Dismiss: <review-id> at <head>`.

The gate also reads verdicts from a PR issue comment and a commit comment. It
accepted `Verdict: REQUEST_CHANGES` there as a verdict. A comment has no review
object and therefore no id in either marker, so it was a verdict that could not
be a block: a later PASS retired it with no record, and a later comment could
override a PASS although no review had requested changes.

## Decision

Channels 3 (PR issue comment) and 4 (commit comment) accept a `PASS` only. A
`REQUEST_CHANGES` in either channel is not a verdict and is not counted. A block
is a `CHANGES_REQUESTED` review object (channel 1), which keeps the #278
retirement rule and its ids.

Channels 1 and 2 are unchanged: an `APPROVED` review and a `COMMENTED` review
that carries a head-bound PASS still count.

## Options considered

- **Give a comment verdict a durable id and extend the grammar.** This is the
  card's first shape. It is a larger change: it would need a second id space,
  author/head checks on comments, and a new `Supersedes:` form. It is also
  weaker than it looks, because a comment can be edited after it is posted.
- **Keep last-wins for comments.** Rejected: that is the failure #274 exposed
  through another channel.
- **Ignore `REQUEST_CHANGES` from comments and commit comments (chosen).** It
  makes the message match the mechanism: the blocking channel is the review.
  A reviewer who wants to block submits a review, which is also the record the
  two retirement markers can name.

## Consequences

- A lone comment `REQUEST_CHANGES` produces "no verdict" rather than a
  `REQUEST_CHANGES` verdict; both fail the gate, but the summary now says what
  is actually true.
- A comment `REQUEST_CHANGES` can no longer override a later PASS.
- A reviewer who loses write access and cannot submit a review also cannot
  block through a comment. That is the intended trade: an unretireable comment
  block would deadlock the head.
- The #278 cases in `test_review_gate_supersede.py` are not edited; the new
  cases live in `test_review_gate_comment_request_changes.py`.
- The base test `test_explicit_request_changes_blocks_docs` in
  `test_review_gate.py` used a commit-comment verdict to exercise the block
  rule. The fixture now uses a `CHANGES_REQUESTED` review, which is the channel
  this decision says blocks; both assertions and the test's intent stay the
  same. The edit is registered in `.github/agent/test-corrections.txt` against
  this ADR.

## Revisit trigger

If a reviewer without write access must block, add the durable comment id and a
retirement grammar in a separate decision rather than restoring last-wins.
