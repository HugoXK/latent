"""Pin the review policy's `authors` contract.

Chief's attribution ruling admits a ``<seat>@<lane>.invalid`` commit author only
where the lane's ``review-policy.json`` lists that exact address under
``authors``. No script in this repository reads ``authors`` yet — the gate
(``review_gate.py``) reads ``requiredPass`` only — so the list is a declaration
the ruling is judged against. This test keeps it narrow and explicit: every
latent seat is admissible, an address that is not a seat stays unattributed, and
classification is exact match only (no wildcard, prefix or domain rule).

The seat addresses are the measured values of each worktree's
``git config user.email``, not names invented here.
"""

from __future__ import annotations

import json
import os
import re
import unittest
from pathlib import Path

# `gate-tests.sh` runs the tests from a flat temp directory, so the repository
# root cannot be derived from __file__ alone; REPO_ROOT is set there and in CI.
ROOT = Path(os.environ.get("REPO_ROOT") or Path(__file__).resolve().parents[2])
POLICY = ROOT / ".github" / "agent" / "review-policy.json"

#: Every latent seat address, read from ``/home/xuke/work/teams/latent/wt/<seat>``
#: ``git config user.email`` on 2026-11-30. The review seats (``review-1``,
#: ``review-2``, ``review-lead``) configure ``HugoXK-bot <hugo2001xk@gmail.com>``
#: and are deliberately absent: the reviewer identity must never author a tip.
SEAT_ADDRESSES = frozenset(
    {
        "dev-1@latent.invalid",
        "dev-2@latent.invalid",
        "dev-3@latent.invalid",
        "dev-lead@latent.invalid",
        "lead@latent.invalid",
        "product@latent.invalid",
        "security@latent.invalid",
        "test@latent.invalid",
    }
)

SEAT_PATTERN = re.compile(r"^[a-z0-9][a-z0-9-]*@latent\.invalid$")


def load_policy() -> dict:
    with POLICY.open(encoding="utf-8") as handle:
        return json.load(handle)


def admitted(policy: dict, address: str) -> bool:
    """Classify one commit-author address exactly as the ruling reads the file."""
    authors = policy.get("authors")
    if not isinstance(authors, list):
        return False
    return any(isinstance(entry, str) and entry == address for entry in authors)


class AuthorsKeyIsPresent(unittest.TestCase):
    def test_authors_is_a_non_empty_list_of_strings(self) -> None:
        policy = load_policy()
        self.assertIn("authors", policy, "review-policy.json has no authors key")
        authors = policy["authors"]
        self.assertIsInstance(authors, list)
        self.assertTrue(authors, "authors must list the seats, not be empty")
        for entry in authors:
            self.assertIsInstance(entry, str)

    def test_every_entry_is_a_latent_seat_address(self) -> None:
        for entry in load_policy()["authors"]:
            self.assertRegex(
                entry,
                SEAT_PATTERN,
                f"{entry!r} is not a plain <seat>@latent.invalid address",
            )

    def test_no_wildcard_or_bare_domain_entry(self) -> None:
        for entry in load_policy()["authors"]:
            self.assertNotIn("*", entry, "a wildcard admits every tip")
            self.assertNotEqual(entry, "@latent.invalid")
            self.assertNotEqual(entry, "latent.invalid")

    def test_no_duplicate_entries(self) -> None:
        authors = load_policy()["authors"]
        self.assertEqual(len(authors), len(set(authors)))

    def test_list_is_exactly_the_latent_seats(self) -> None:
        listed = set(load_policy()["authors"])
        self.assertEqual(listed - SEAT_ADDRESSES, set(), "unexpected authors entries")
        self.assertEqual(SEAT_ADDRESSES - listed, set(), "seat addresses missing")


class Attribution(unittest.TestCase):
    def test_each_seat_is_admitted(self) -> None:
        policy = load_policy()
        for address in sorted(SEAT_ADDRESSES):
            self.assertTrue(admitted(policy, address), address)

    def test_unlisted_addresses_stay_unattributed(self) -> None:
        policy = load_policy()
        for address in (
            "nobody@latent.invalid",
            "dev-4@latent.invalid",
            "Dev-1@latent.invalid",
            "dev-1@latent.invalid.evil",
            "dev-1@latent.invalid ",
            "",
        ):
            self.assertFalse(admitted(policy, address), repr(address))

    def test_no_prefix_or_domain_widening(self) -> None:
        policy = load_policy()
        for address in ("dev@latent.invalid", "test@latent", "x@y.invalid"):
            self.assertFalse(admitted(policy, address), address)


class GateIdentityStaysSeparate(unittest.TestCase):
    def test_reviewer_identity_is_never_an_author(self) -> None:
        policy = load_policy()
        authors = set(policy["authors"])
        self.assertNotIn(policy["requiredPass"], authors)
        for login in policy["reviewers"]:
            self.assertNotIn(login, authors)
        for login in policy["writers"]:
            self.assertNotIn(login, authors)


if __name__ == "__main__":
    unittest.main()
