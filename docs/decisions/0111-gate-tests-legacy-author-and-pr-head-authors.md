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

## Amendment 2026-12-29 — read the policy at the PR base (#791)

`test_review_policy_authors_merge.py` and `test_review_policy_authors_pr_head.py`
shared a `load_policy()` that opened `.github/agent/review-policy.json` in the
working tree. At a PR head that file is the PR's own edit, so a pull request
could widen `authors` or `legacyAuthors` and its author checks would admit the
widened identity. Both tests now import `load_policy()` from
`.github/scripts/review_policy.py`, which reads the blob with
`git show <ref>:.github/agent/review-policy.json`. The ref is
`REVIEW_POLICY_REF` when set, otherwise `BASE_SHA` (exported by
`gate-tests.sh`); with neither set the loader raises and does not fall back to
the worktree.

The AC2 regression is a new file,
`.github/scripts/test_review_policy_base_ref.py`: it builds a fixture repository
whose base policy does not admit an identity and whose head/worktree policy
does, then checks that loading at the base still rejects that identity and that
a seat the base policy admits passes. It must be a separate file because
`gate-tests.sh` runs base copies of existing test files and only the PR's new
test files; edits inside the two named files do not execute at this PR head.
The existing correction registration for
`test_review_policy_authors_merge.py` (#786) continues to cover that file;
`test_review_policy_authors_pr_head.py` is registered as a correction for
#791 because the guard rejects any head diff in a base test. This change
replaces the working-tree loader with the base-ref loader and keeps every
test method and assertion count; it does not weaken an expected value.

A local direct run must set `BASE_SHA` to the PR base (or set
`REVIEW_POLICY_REF` to a commit/ref whose policy should be used). Without one,
`python3 -m unittest discover -s .github/scripts -p "test_*.py"` fails loudly by
design. `review_gate.py` and `.github/agent/review-policy.json` are unchanged.

Rollback: revert `.github/scripts/review_policy.py`, the two test-file imports
and `.github/scripts/test_review_policy_base_ref.py` in one commit; the policy
file and the gate engine stay as they are.
