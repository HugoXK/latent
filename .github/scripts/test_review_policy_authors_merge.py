"""Pin the review policy's ``mergeIdentities`` contract.

``authors`` holds one commit-author address per seat worktree and nothing else
(ADR 0026). A squash merge to ``main`` is authored by an address GitHub derives
from the merging account, which is not a seat, so recording it in ``authors``
would make that list mean two different things. This policy therefore carries a
second key with a second meaning:

* ``authors`` — the seat worktrees' own commit addresses;
* ``mergeIdentities`` — the addresses GitHub writes when a merge lands on ``main``;
* ``legacyAuthors`` — historical pre-policy seat-bot identities admitted for the
  main-history and PR-head author checks only (issue #786); never a general
  allowlist and never added to ``authors`` or ``mergeIdentities``.

The classification is exact match only. GitHub App authors (``<id>+<login>[bot]``
noreply addresses) are admitted by derivation, not by listing them: the set of
installed Apps is not a property of this repository.

The history assertion is deliberately windowed. Squash commits that landed before
``mergeIdentities`` existed are outside every key, and a full-history assertion
would therefore be red on the day it is written. The window starts at the commit
that introduced the key, which is the earliest point the rule could apply.

Nothing here reads a network: the window is computed from the local ``git``
history, and the negative matrix exercises a pure function.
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
POLICY_PATH_IN_REPO = ".github/agent/review-policy.json"

#: The GitHub-derived form of a squash-merge author: account id + login.
MERGE_IDENTITY_PATTERN = re.compile(
    r"^\d+\+[A-Za-z0-9-]+@users\.noreply\.github\.com$"
)

#: The GitHub-derived form of a GitHub App author. Matched, never listed.
APP_AUTHOR_PATTERN = re.compile(
    r"^\d+\+[A-Za-z0-9-]+\[bot\]@users\.noreply\.github\.com$"
)

#: A seat address: lowercase lane name at the `.invalid` domain. Kept as a
#: shape, not as a list of addresses, so renaming a seat does not fail here.
SEAT_PATTERN = re.compile(r"^[a-z0-9][a-z0-9-]*@latent\.invalid$")

#: The seat population the card fixes. `authors` stays exactly this wide; new
#: identities go into `mergeIdentities`, never into `authors`.
SEAT_COUNT = 8


def load_policy() -> dict:
    with POLICY.open(encoding="utf-8") as handle:
        return json.load(handle)


def main_author_violations(emails: list[str], policy: dict) -> list[str]:
    """Return the addresses in ``emails`` the policy does not admit.

    Pure: no filesystem, no git, no network. Classification is exact match
    against ``authors`` plus ``mergeIdentities`` plus ``legacyAuthors`` (issue
    #786); GitHub App authors are admitted by their derived address shape.
    Anything else — a look-alike, a different case, a trailing space, the empty
    string — is a violation. Duplicates are reported once, in first-seen order,
    so a 70-commit history names the address once.
    """
    admitted = set(policy.get("authors") or [])
    admitted |= set(policy.get("mergeIdentities") or [])
    admitted |= set(policy.get("legacyAuthors") or [])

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


def main_ref() -> str:
    """The local name of the mainline, or a hard failure naming both refs."""
    for ref in ("origin/main", "main"):
        result = subprocess.run(
            ["git", "-C", str(ROOT), "rev-parse", "--verify", "--quiet", ref],
            capture_output=True,
            text=True,
            check=False,
        )
        if result.returncode == 0:
            return ref
    raise AssertionError(
        "neither origin/main nor main resolves in this checkout; the main-author "
        "window cannot be read, so this test fails instead of passing silently"
    )


def merge_identities_boundary(ref: str) -> str:
    """The first commit on ``ref`` that introduced ``mergeIdentities``, if any."""
    out = git(
        "log",
        "--reverse",
        "--format=%H",
        "-SmergeIdentities",
        ref,
        "--",
        POLICY_PATH_IN_REPO,
    )
    for line in out.splitlines():
        if line.strip():
            return line.strip()
    return ""


class MergeIdentitiesKey(unittest.TestCase):
    def test_key_is_a_non_empty_list_of_strings(self) -> None:
        policy = load_policy()
        self.assertIn(
            "mergeIdentities",
            policy,
            "review-policy.json has no mergeIdentities key; a squash-merge author "
            "then has no key that names it",
        )
        identities = policy["mergeIdentities"]
        self.assertIsInstance(identities, list)
        self.assertTrue(
            identities, "mergeIdentities must name the merge author, not be empty"
        )
        for entry in identities:
            self.assertIsInstance(entry, str)

    def test_every_entry_is_a_github_derived_merge_identity(self) -> None:
        # Shape only: the account id and login are GitHub's to change.
        for entry in load_policy()["mergeIdentities"]:
            self.assertRegex(
                entry,
                MERGE_IDENTITY_PATTERN,
                f"{entry!r} is not a <id>+<login>@users.noreply.github.com address",
            )

    def test_no_duplicate_entries(self) -> None:
        identities = load_policy()["mergeIdentities"]
        self.assertEqual(len(identities), len(set(identities)))

    def test_key_is_disjoint_from_authors(self) -> None:
        policy = load_policy()
        overlap = set(policy["authors"]) & set(policy["mergeIdentities"])
        self.assertEqual(
            overlap, set(), "a merge identity must not also be listed as a seat"
        )

    def test_authors_stays_exactly_the_seat_population(self) -> None:
        authors = load_policy()["authors"]
        self.assertEqual(
            len(authors),
            SEAT_COUNT,
            "authors must still hold one address per seat worktree",
        )
        for entry in authors:
            self.assertRegex(entry, SEAT_PATTERN, f"{entry!r} is not a seat address")
        self.assertFalse(
            any(MERGE_IDENTITY_PATTERN.match(entry) for entry in authors),
            "a merge identity was added to authors instead of mergeIdentities",
        )


class NoteStatesTheSplit(unittest.TestCase):
    """The `note` must say which key means what; a silent second key lies."""

    def setUp(self) -> None:
        self.note = load_policy()["note"].lower()

    def test_note_names_the_new_key(self) -> None:
        self.assertIn("mergeidentities", self.note)

    def test_note_calls_it_a_squash_merge_identity(self) -> None:
        self.assertIn("squash merge", self.note)

    def test_note_carves_out_github_app_authors(self) -> None:
        self.assertIn("[bot]@users.noreply.github.com", self.note)

    def test_note_keeps_the_authors_meaning_intact(self) -> None:
        self.assertIn("one per seat worktree", self.note)
        self.assertIn(
            "holds commit author addresses only, one per seat worktree, and nothing else",
            self.note,
            "`authors` must not be re-described as covering merge identities",
        )


class ViolationMatrix(unittest.TestCase):
    """Negative matrix for the pure classifier; the card's rows, row for row."""

    def setUp(self) -> None:
        self.policy = load_policy()

    def test_seats_and_merge_identities_are_clean(self) -> None:
        admitted = list(self.policy["authors"]) + list(self.policy["mergeIdentities"])
        self.assertTrue(admitted, "an empty policy would make this vacuous")
        self.assertEqual(main_author_violations(admitted, self.policy), [])

    def test_an_unrelated_invalid_address_is_a_violation(self) -> None:
        self.assertEqual(
            main_author_violations(["nobody@latent.invalid"], self.policy),
            ["nobody@latent.invalid"],
        )

    def test_a_seat_in_another_case_is_a_violation(self) -> None:
        seat = self.policy["authors"][0]
        flipped = seat[:1].upper() + seat[1:]
        self.assertNotEqual(flipped, seat)
        self.assertEqual(
            main_author_violations([flipped], self.policy), [flipped]
        )

    def test_a_trailing_space_is_a_violation(self) -> None:
        seat = self.policy["authors"][0]
        padded = seat + " "
        self.assertEqual(main_author_violations([padded], self.policy), [padded])

    def test_the_empty_string_is_a_violation(self) -> None:
        self.assertEqual(main_author_violations([""], self.policy), [""])

    def test_github_app_authors_are_admitted_by_derivation(self) -> None:
        emails = [
            "123+dependabot[bot]@users.noreply.github.com",
            "456+github-actions[bot]@users.noreply.github.com",
        ]
        self.assertEqual(main_author_violations(emails, self.policy), [])

    def test_an_unlisted_merge_identity_is_a_violation(self) -> None:
        # The card's `87640074+nobody@…` row, with the account id read from the
        # policy instead of pinned here: the login differs, so the address is a
        # merge identity shape the policy does not admit.
        identities = self.policy.get("mergeIdentities") or []
        self.assertTrue(identities, "mergeIdentities must not be empty")
        account_id = identities[0].split("+", 1)[0]
        unlisted = f"{account_id}+nobody@users.noreply.github.com"
        self.assertNotIn(unlisted, identities)
        self.assertEqual(
            main_author_violations([unlisted], self.policy), [unlisted]
        )

    def test_a_bot_suffix_without_the_derived_id_is_a_violation(self) -> None:
        # `[bot]` alone is not the rule; the numeric account id is.
        email = "dependabot[bot]@users.noreply.github.com"
        self.assertEqual(main_author_violations([email], self.policy), [email])


class LegacyAuthorsKey(unittest.TestCase):
    """The narrow ``legacyAuthors`` escape hatch for pre-policy history (#786)."""

    def setUp(self) -> None:
        self.policy = load_policy()

    def test_key_is_a_non_empty_list_of_strings(self) -> None:
        self.assertIn(
            "legacyAuthors",
            self.policy,
            "review-policy.json has no legacyAuthors key; the historical #785 "
            "author then has no key that names it",
        )
        legacy = self.policy["legacyAuthors"]
        self.assertIsInstance(legacy, list)
        self.assertTrue(legacy, "legacyAuthors must name the identity, not be empty")
        for entry in legacy:
            self.assertIsInstance(entry, str)

    def test_key_names_only_historical_identities_admitted_by_the_policy(self) -> None:
        legacy = self.policy["legacyAuthors"]
        self.assertIsInstance(legacy, list)
        self.assertTrue(
            legacy, "legacyAuthors must name the historical identities, not be empty"
        )
        for entry in legacy:
            self.assertIsInstance(entry, str)
            self.assertEqual(
                main_author_violations([entry], self.policy),
                [],
                f"{entry!r} is listed in legacyAuthors but is not admitted by the "
                "current policy",
            )
        self.assertEqual(
            set(legacy) & set(self.policy["authors"]),
            set(),
            "a legacy author must not also be listed as a seat",
        )
        self.assertEqual(
            set(legacy) & set(self.policy["mergeIdentities"]),
            set(),
            "a legacy author must not also be listed as a merge identity",
        )

    def test_key_is_disjoint_from_authors_and_merge_identities(self) -> None:
        legacy = set(self.policy["legacyAuthors"])
        self.assertEqual(legacy & set(self.policy["authors"]), set())
        self.assertEqual(legacy & set(self.policy["mergeIdentities"]), set())

    def test_note_explains_legacy_authors_is_not_an_allowlist(self) -> None:
        note = self.policy["note"].lower()
        self.assertIn("legacyauthors", note)
        self.assertIn("not a general allowlist", note)
        self.assertIn("not added to `authors`", note)
        self.assertIn("not added to `mergeidentities`", note)

    def test_legacy_author_is_admitted_by_the_classifier(self) -> None:
        for email in self.policy["legacyAuthors"]:
            self.assertEqual(
                main_author_violations([email], self.policy),
                [],
                f"{email!r} is listed in legacyAuthors but the classifier rejects it",
            )

    def test_an_unlisted_noreply_identity_is_still_a_violation(self) -> None:
        email = "other-dev@users.noreply.github.com"
        self.assertNotIn(email, self.policy["legacyAuthors"])
        self.assertEqual(main_author_violations([email], self.policy), [email])


class MainHistoryWindow(unittest.TestCase):
    """`main` authors since `mergeIdentities` landed must all be admitted."""

    @classmethod
    def setUpClass(cls) -> None:
        cls.ref = main_ref()
        cls.boundary = merge_identities_boundary(cls.ref)

    def test_every_author_since_the_key_was_introduced_is_admitted(self) -> None:
        if not self.boundary:
            # Before this pull request merges the key is not on main yet, so
            # there is no window to check. Say so out loud rather than skipping.
            print("mergeIdentities not on main yet; history window empty")
            return

        emails = [
            line.strip()
            for line in git(
                "log", f"{self.boundary}^..{self.ref}", "--format=%ae"
            ).splitlines()
            if line.strip()
        ]
        self.assertTrue(
            emails, f"{self.boundary}^..{self.ref} is empty; the window is wrong"
        )
        violations = main_author_violations(emails, load_policy())
        self.assertEqual(
            violations,
            [],
            "these main authors fall outside authors | mergeIdentities | "
            "legacyAuthors and are not derivable GitHub App authors",
        )


if __name__ == "__main__":
    unittest.main()
