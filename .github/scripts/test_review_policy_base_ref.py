"""The author gate tests must classify with the policy at the PR base, not HEAD.

``gate-tests.sh`` runs base copies of the existing test files and only the PR's
new test files, so this regression lives in its own file (#791). It builds a
small repository with a base policy and a head/worktree policy that adds an
unapproved identity, then checks the shared loader takes the base blob.
"""

from __future__ import annotations

import json
import os
import subprocess
import tempfile
import unittest
from pathlib import Path
from unittest import mock

from review_policy import load_policy
from test_review_policy_authors_merge import main_author_violations
from test_review_policy_authors_pr_head import pr_head_author_violations

POLICY_PATH = Path(".github/agent/review-policy.json")
SEAT = "dev-1@latent.invalid"
MERGE_IDENTITY = "123+HugoXK@users.noreply.github.com"
LEGACY = "legacy@users.noreply.github.com"
UNAPPROVED = "unapproved@users.noreply.github.com"


def policy_with(extra_identity: bool = False, key: str = "legacyAuthors") -> dict:
    policy = {
        "authors": [SEAT],
        "mergeIdentities": [MERGE_IDENTITY],
        "legacyAuthors": [LEGACY],
        "note": "test fixture",
    }
    if extra_identity:
        policy[key].append(UNAPPROVED)
    return policy


def git(root: Path, *args: str) -> str:
    env = os.environ.copy()
    env.update(
        {
            "GIT_AUTHOR_NAME": "Policy Fixture",
            "GIT_AUTHOR_EMAIL": "policy-fixture@latent.invalid",
            "GIT_COMMITTER_NAME": "Policy Fixture",
            "GIT_COMMITTER_EMAIL": "policy-fixture@latent.invalid",
        }
    )
    result = subprocess.run(
        ["git", "-C", str(root), *args],
        capture_output=True,
        text=True,
        check=False,
        env=env,
    )
    if result.returncode != 0:
        raise AssertionError(
            f"git {' '.join(args)} failed ({result.returncode}): {result.stderr.strip()}"
        )
    return result.stdout


class BasePolicyFixture(unittest.TestCase):
    """A repository whose base and head policies disagree about one identity."""

    def make_repo(self, key: str) -> tuple[Path, str, str]:
        scratch = tempfile.TemporaryDirectory()
        self.addCleanup(scratch.cleanup)
        root = Path(scratch.name)
        git(root, "init", "-q")
        policy_file = root / POLICY_PATH
        policy_file.parent.mkdir(parents=True)
        policy_file.write_text(json.dumps(policy_with(), indent=2) + "\n", encoding="utf-8")
        git(root, "add", str(POLICY_PATH))
        git(root, "commit", "-q", "-m", "base policy")
        base = git(root, "rev-parse", "HEAD").strip()
        policy_file.write_text(
            json.dumps(policy_with(extra_identity=True, key=key), indent=2) + "\n",
            encoding="utf-8",
        )
        git(root, "add", str(POLICY_PATH))
        git(root, "commit", "-q", "-m", "head policy")
        head = git(root, "rev-parse", "HEAD").strip()
        return root, base, head

    def test_base_policy_classifies_the_pr_head_not_the_worktree(self) -> None:
        for key in ("authors", "legacyAuthors"):
            with self.subTest(key=key):
                root, base, _ = self.make_repo(key)
                with mock.patch.dict(
                    os.environ, {"BASE_SHA": base, "REVIEW_POLICY_REF": ""}
                ):
                    policy = load_policy(root=root)

                self.assertNotIn(
                    UNAPPROVED,
                    policy[key],
                    "load_policy read the head/worktree policy instead of the base",
                )
                self.assertEqual(
                    main_author_violations([UNAPPROVED], policy), [UNAPPROVED]
                )
                self.assertEqual(
                    pr_head_author_violations([UNAPPROVED], policy), [UNAPPROVED]
                )

    def test_a_seat_the_base_policy_admits_still_passes(self) -> None:
        root, base, _ = self.make_repo("legacyAuthors")
        with mock.patch.dict(
            os.environ, {"BASE_SHA": base, "REVIEW_POLICY_REF": ""}
        ):
            policy = load_policy(root=root)

        self.assertEqual(main_author_violations([SEAT], policy), [])
        self.assertEqual(pr_head_author_violations([SEAT], policy), [])

    def test_review_policy_ref_wins_over_base_sha(self) -> None:
        root, base, head = self.make_repo("legacyAuthors")
        with mock.patch.dict(
            os.environ, {"BASE_SHA": base, "REVIEW_POLICY_REF": head}
        ):
            policy = load_policy(root=root)

        self.assertIn(UNAPPROVED, policy["legacyAuthors"])

    def test_no_base_ref_fails_loudly(self) -> None:
        root, _, _ = self.make_repo("legacyAuthors")
        with mock.patch.dict(
            os.environ, {"BASE_SHA": "", "REVIEW_POLICY_REF": ""}
        ):
            with self.assertRaises(RuntimeError) as raised:
                load_policy(root=root)

        message = str(raised.exception)
        self.assertIn("REVIEW_POLICY_REF", message)
        self.assertIn("BASE_SHA", message)
