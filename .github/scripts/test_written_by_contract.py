"""Pin the one meaning of the review policy's ``authors`` key.

``review-policy.json``'s ``authors`` list holds **commit-author email
addresses**, one per seat. The team rule for a PR body's ``Written-by:`` line
reuses the same word for a different thing: a free-form seat name such as
``Latent Dev 1`` or ``Latent Test`` (``Latent Dev 2 (Developer)`` also occurs).

The consumer that exists outside this repository (``fledge``
``scripts/lib/pr-body.mjs:97,104-107``) reads ``authors`` as the ``Written-by:``
whitelist. Porting it here unmodified would fail every latent PR, because no
latent ``Written-by:`` value is an address. Latent keeps a single meaning:
``authors`` is commit authors only, and ``Written-by:`` is not validated against
it. This test pins that statement in the policy ``note`` and pins the two
directions of the classification, so the next lane that ports the consumer sees
the ruling instead of guessing it.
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

#: The eight seat addresses, the measured ``git config user.email`` of each
#: latent seat worktree. The commit-author meaning is exactly this set.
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

#: Every ``Written-by:`` value measured across merged latent pull requests
#: (33 occurrences on 2026-11-30): seat names and one decorated variant. None is
#: an address, which is why a name whitelist cannot be reliable and the ruling
#: is "not validated" rather than "list the names".
WRITTEN_BY_SEEN = (
    "Latent Dev 1",
    "Latent Dev 2 (Developer)",
    "Latent Dev 3",
    "Latent Lead",
    "Latent Test",
)


def load_policy() -> dict:
    with POLICY.open(encoding="utf-8") as handle:
        return json.load(handle)


def attribution_list(policy: dict) -> list[str]:
    """Read the ``authors`` list the way the fledge consumer does.

    Ported from ``fledge scripts/lib/pr-body.mjs:97``: the array is lowercased
    before it is compared.
    """
    authors = policy.get("authors")
    if not isinstance(authors, list):
        return []
    return [entry.lower() for entry in authors if isinstance(entry, str)]


def check_attribution(policy: dict, written_by: str) -> bool:
    """Classify a ``Written-by:`` value the way the fledge consumer does.

    Ported from ``fledge scripts/lib/pr-body.mjs:104-107``.
    """
    return written_by.strip().lower() in attribution_list(policy)


class PolicyNoteStatesTheRuling(unittest.TestCase):
    def test_note_says_authors_is_the_commit_author_list(self) -> None:
        note = load_policy().get("note", "")
        self.assertIn(
            "commit author",
            note.lower(),
            "the policy note must say `authors` holds commit-author addresses",
        )

    def test_note_says_written_by_is_not_validated_against_authors(self) -> None:
        note = load_policy().get("note", "").lower()
        self.assertIn(
            "written-by",
            note,
            "the policy note must name the `Written-by:` header",
        )
        self.assertIn(
            "not validated",
            note,
            "the policy note must state that `Written-by:` is not validated "
            "against `authors`",
        )


class AuthorsStillMeansCommitAuthors(unittest.TestCase):
    def test_every_entry_is_a_plain_seat_address(self) -> None:
        for entry in load_policy()["authors"]:
            self.assertRegex(
                entry,
                SEAT_PATTERN,
                f"{entry!r} is not a plain <seat>@latent.invalid address",
            )

    def test_the_list_is_exactly_the_eight_seats(self) -> None:
        listed = set(load_policy()["authors"])
        self.assertEqual(listed - SEAT_ADDRESSES, set(), "unexpected authors entries")
        self.assertEqual(SEAT_ADDRESSES - listed, set(), "seat addresses missing")

    def test_each_seat_address_is_admitted(self) -> None:
        policy = load_policy()
        for address in sorted(SEAT_ADDRESSES):
            self.assertTrue(
                address in attribution_list(policy),
                f"{address} lost its commit-author meaning",
            )


class WrittenByIsNotAnAuthorsEntry(unittest.TestCase):
    def test_seen_written_by_values_are_never_admitted(self) -> None:
        policy = load_policy()
        for value in WRITTEN_BY_SEEN:
            self.assertNotIn("@", value)
            self.assertFalse(
                check_attribution(policy, value),
                f"{value!r} must not be read as a commit-author address",
            )

    def test_no_seat_name_was_moved_into_the_authors_list(self) -> None:
        authors = {entry.lower() for entry in load_policy()["authors"]}
        for value in WRITTEN_BY_SEEN:
            self.assertNotIn(value.lower(), authors, f"{value!r} is not an address")


if __name__ == "__main__":
    unittest.main()
