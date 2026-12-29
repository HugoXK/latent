"""Check that every commit on a pull request branch is authored by an admitted identity.

``test_review_policy_authors_merge.py`` windows the main history since
``mergeIdentities`` was introduced. A pull request branch adds commits before it
merges, so an unlisted author address can reach a PR head without ever appearing
in that main-history window. This test closes the gap: it reads the commits in
``BASE_SHA..HEAD`` and applies the same admitted set — ``authors`` plus
``mergeIdentities`` plus ``legacyAuthors`` (issue #786), with GitHub App authors
admitted by their derived shape — so a non-admitted PR-branch author fails on
the pull request itself.

The classifier is pure; the git range is read from the local history. When
``BASE_SHA`` is unset the base falls back to ``git merge-base`` with
``origin/main`` (then ``main``); if no base can be resolved the test fails
loudly instead of passing silently.
"""

from __future__ import annotations

import json
import os
import re
import subprocess
import unittest
from pathlib import Path

# `gate-tests.sh` runs the tests from a flat temp directory, so the repository
# root cannot be derived from __file__ alone; REPO_ROOT is set there and in CI.
ROOT = Path(os.environ.get("REPO_ROOT") or Path(__file__).resolve().parents[2])
POLICY = ROOT / ".github" / "agent" / "review-policy.json"

#: The GitHub-derived form of a GitHub App author. Matched, never listed.
APP_AUTHOR_PATTERN = re.compile(
    r"^\d+\+[A-Za-z0-9-]+\[bot\]@users\.noreply\.github\.com$"
)


def load_policy() -> dict:
    with POLICY.open(encoding="utf-8") as handle:
        return json.load(handle)


def admitted_identities(policy: dict) -> set[str]:
    """The exact-match addresses admitted by the policy, across all three keys."""
    admitted = set(policy.get("authors") or [])
    admitted |= set(policy.get("mergeIdentities") or [])
    admitted |= set(policy.get("legacyAuthors") or [])
    return admitted


def pr_head_author_violations(emails: list[str], policy: dict) -> list[str]:
    """Return the PR-head addresses the policy does not admit.

    Pure: no filesystem, no git, no network. Exact match against ``authors``,
    ``mergeIdentities`` and ``legacyAuthors``; GitHub App authors are admitted
    by their derived address shape. Duplicates are reported once, in
    first-seen order.
    """
    admitted = admitted_identities(policy)

    violations: list[str] = []
    for email in emails:
        if email in admitted:
            continue
        if APP_AUTHOR_PATTERN.match(email):
            continue
        if email not in violations:
            violations.append(email)
    return violations


def git(*args: str) -> str:
    result = subprocess.run(
        ["git", "-C", str(ROOT), *args],
        capture_output=True,
        text=True,
        check=False,
    )
    if result.returncode != 0:
        raise AssertionError(
            f"git {' '.join(args)} failed ({result.returncode}): "
            f"{result.stderr.strip()}"
        )
    return result.stdout


def pr_base() -> str:
    """The PR base sha: ``BASE_SHA`` when set, else merge-base with the mainline."""
    explicit = os.environ.get("BASE_SHA", "").strip()
    if explicit:
        resolved = subprocess.run(
            ["git", "-C", str(ROOT), "rev-parse", "--verify", "--quiet",
             f"{explicit}^{{commit}}"],
            capture_output=True,
            text=True,
            check=False,
        )
        if resolved.returncode != 0:
            raise AssertionError(
                f"BASE_SHA={explicit!r} does not resolve to a commit in this "
                "checkout; the PR-head author range cannot be read"
            )
        return resolved.stdout.strip() or explicit
    for ref in ("origin/main", "main"):
        merged = subprocess.run(
            ["git", "-C", str(ROOT), "merge-base", ref, "HEAD"],
            capture_output=True,
            text=True,
            check=False,
        )
        if merged.returncode == 0 and merged.stdout.strip():
            return merged.stdout.strip()
    raise AssertionError(
        "BASE_SHA is unset and neither origin/main nor main resolves in this "
        "checkout; the PR-head author range cannot be read"
    )


class PrHeadAuthorClassifier(unittest.TestCase):
    """Negative matrix for the pure PR-head classifier."""

    def setUp(self) -> None:
        self.policy = load_policy()

    def test_policy_identities_are_admitted(self) -> None:
        admitted = sorted(admitted_identities(self.policy))
        self.assertTrue(admitted, "an empty policy would make this vacuous")
        self.assertEqual(pr_head_author_violations(admitted, self.policy), [])

    def test_an_unlisted_identity_is_rejected(self) -> None:
        email = "nobody@users.noreply.github.com"
        self.assertNotIn(email, admitted_identities(self.policy))
        self.assertEqual(
            pr_head_author_violations([email], self.policy), [email]
        )

    def test_a_different_case_is_rejected(self) -> None:
        legacy = self.policy["legacyAuthors"][0]
        flipped = legacy[:1].upper() + legacy[1:]
        self.assertNotEqual(flipped, legacy)
        self.assertEqual(
            pr_head_author_violations([flipped], self.policy), [flipped]
        )

    def test_github_app_authors_are_admitted_by_derivation(self) -> None:
        emails = [
            "123+dependabot[bot]@users.noreply.github.com",
            "456+github-actions[bot]@users.noreply.github.com",
        ]
        self.assertEqual(pr_head_author_violations(emails, self.policy), [])


class PrHeadHistory(unittest.TestCase):
    """Every commit in BASE_SHA..HEAD must be authored by an admitted identity."""

    def test_pr_head_authors_are_admitted(self) -> None:
        base = pr_base()
        emails = [
            line.strip()
            for line in git(
                "log", f"{base}..HEAD", "--format=%ae"
            ).splitlines()
            if line.strip()
        ]
        if not emails:
            print(f"no commits in {base}..HEAD; PR-head author range is empty")
            return
        violations = pr_head_author_violations(emails, load_policy())
        self.assertEqual(
            violations,
            [],
            "these PR-head authors fall outside authors | mergeIdentities | "
            "legacyAuthors and are not derivable GitHub App authors",
        )


if __name__ == "__main__":
    unittest.main()
