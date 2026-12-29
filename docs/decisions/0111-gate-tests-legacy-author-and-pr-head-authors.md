# 0111 — Admit the historical `latent-dev` noreply author and check PR-head authors

- **Status:** accepted (T2; a PASS at the tip is the gate)
- **Date:** 2026-12-29
- **Owner:** HugoXK
- **Issue:** #786
- **Decision owner:** Latent Lead for #786

## Context

`gate-tests` fails on every pull request based on `main` at `1ded5972`.
`.github/scripts/test_review_policy_authors_merge.py`
(`MainHistoryWindow.test_every_author_since_the_key_was_introduced_is_admitted`)
rejects commit author `latent-dev@users.noreply.github.com`. The commits are
`354656af5ec0` and `39fdf1c11933`, authored by `Latent Dev
<latent-dev@users.noreply.github.com>` on the #781 branch and landed on `main`
via the #785 merge `da1970ce4d7f`. That address is not in
`.github/agent/review-policy.json` (`authors` or `mergeIdentities`).

`main` is protected with non-fast-forward and no force-push, so history cannot
be rewritten. `authors` holds one commit-author address per seat worktree and
must stay exactly the eight `@latent.invalid` seats (ADR 0026).

## Decision

Add a `legacyAuthors` key to `.github/agent/review-policy.json` listing ONLY
`latent-dev@users.noreply.github.com`, a historical pre-policy seat-bot identity
from #785. `legacyAuthors` is admitted by the history check in
`test_review_policy_authors_merge.py` and by the new PR-head check
`test_review_policy_authors_pr_head.py`, which reads
`git log $BASE_SHA..HEAD --format=%ae` (falling back to `merge-base` with
`origin/main` when `BASE_SHA` is unset) and rejects any author outside
`authors | mergeIdentities | legacyAuthors`, except GitHub App authors admitted
by their derived shape. The edit to `test_review_policy_authors_merge.py` is
registered as a correction in `.github/agent/test-corrections.txt`.

`legacyAuthors` is not added to `authors` (stays eight `@latent.invalid` seats),
is not added to `mergeIdentities`, and is not a general allowlist: it exists
only so existing main history and the PR that repairs the gate can pass.

## Why not rewrite history or widen `authors`

Rewriting `main` needs a force-push, which is forbidden, and a new `authors`
entry would redefine the seat list. A dedicated key keeps the historical
identity's narrow purpose visible and lets a later change delete it once the
#785 commits fall outside the window.

## Consequences

- The main-history window and PR-head authors now pass for admitted identities;
  an unlisted PR-branch author still fails the PR itself.
- The test correction is visible in `test-corrections.txt` and bounded by the
  guard's def/assert count checks.
- Rollback: remove the `legacyAuthors` key and the correction registration; the
  gate returns to failing on pre-existing main history, not on new work.

## Reconsider when

The #785 commits fall outside the history window or another legacy identity is
discovered; both reopen this ADR rather than widening `authors`.

## Amendment 2026-12-29 — second pre-policy identity (#793)

`gate-tests` on #545 also rejects pre-policy merge commit `533c3c7f` on the
promotion branch, authored by `xuke127@huawei.com` on 2026-12-09 before the
policy existed; that commit never landed on `main`. Add
`xuke127@huawei.com` to `legacyAuthors` alongside
`latent-dev@users.noreply.github.com`. The history tests must compare observed
authors against the identities admitted by the current policy (including
`legacyAuthors`) rather than pinning the legacy list to a single historical
address. `authors` stays exactly the eight `@latent.invalid` seats and
`mergeIdentities` is unchanged. The correction registration in
`.github/agent/test-corrections.txt` continues to cover
`.github/scripts/test_review_policy_authors_merge.py`.
