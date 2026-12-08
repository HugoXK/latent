# 0088 — An edited owner approval comment cannot bind an approval

- Status: accepted
- Date: 2026-12-08
- Issue: #560
- Risk: T2 (review gate; no ledger, verifier or promotion path)

## Context

ADR 0091 (#552) made the `- Owner approval:` line mean something: `pr-lint`
reads the comment the line names, checks that its author is an owner, and
requires the text to name the head sha under review.

It reads the comment's **current** `body`. GitHub also returns `created_at` and
`updated_at`, and the check ignored both. So an owner could approve head A, the
branch could move to head B, and an edit to the same comment could make the
current body name B. The record would then say the owner approved B, although
the text that was written named A. A comment can also be edited to add a head
sha at any time, so "the text names the head" describes the present, not the
moment the approval was given.

## Decision

`owner_approval_error` refuses a comment whose `updated_at` is later than its
`created_at`. The message names the comment, both timestamps, and says the
comment was edited. The check is the fact of the edit, not the diff: a
whitespace-only edit is refused as well, and no body comparison is made.

An unedited comment that names the head still passes. A missing timestamp is
not evidence of an edit and does not refuse; the head binding still applies.
GitHub returns both fields on `/issues/comments/{id}`, so the missing-field path
is a stale payload, not an escape a caller can manufacture.

## Options considered

- **Compare the body with the approved text.** Rejected: the API returns only
  the current body; there is no earlier text to compare, and storing one would
  need a second source of truth.
- **Bind by `created_at` alone.** Rejected: the body can still be edited after
  that timestamp, so the text is not the text that was created.
- **Accept an edit when it only fixes whitespace.** Rejected by AC3: the rule is
  about the record being edited, and deciding by diff invites a body-normalising
  bypass.
- **Require a fresh comment after an edit.** This is the consequence, not a new
  mechanism: an owner who needs to correct a comment posts a new one and quotes
  its id. The line already carries an id, so the contract does not change.

## Consequences

- An owner approval is immutable in the sense that matters: the comment it names
  must not have changed since it was written.
- A typo fix invalidates the approval; the owner must post a new comment.
- The twelve cases that pin head binding and author identity in
  `test_pr_lint_owner_approval_binds_head.py` are unchanged; the edit check is a
  separate new test file.

## Revisit trigger

If editing for a typo becomes common, add an immutable signature (for example a
nonce minted in the approval comment and quoted in the pull request body) rather
than relaxing the timestamp rule.
