"""Pin the review policy's `t3Seats` ruling.

`.github/agent/review-policy.json` used to say nothing about `t3Seats`. The
shared checker (`/home/xuke/work/teams/bin/check-verdict.sh:86-105`) reads the
policy at the pull request's BASE ref and, when the key is absent, applies the
PLAYBOOK 11.16 floor of two seats; with a single admitted login it then fails
closed ("asks 2 seats but names 1 login"). A T3 could therefore never merge.

Ruling C (Chief, 2026-12-06) settles it in the policy itself instead of in the
helper: one seat is enough for this repository, and the second signature moves
to an explicit Security CLEAR plus the Chief's delegated owner line. The four
points of that ruling have to stay readable in `note`, because the helper only
reads numbers while a human reads the justification; a later edit that drops a
point would leave a policy that no longer says what it means.

This test keeps the declaration narrow: the key is the integer 1, the version
moved, and each of the four points is still stated in words.
"""

from __future__ import annotations

import json
import os
import unittest
from pathlib import Path

# `gate-tests.sh` runs the base copy of the tests from a flat temp directory and
# exports REPO_ROOT so a test can still read a repository file; CI does the same.
ROOT = Path(os.environ.get("REPO_ROOT") or Path(__file__).resolve().parents[2])
POLICY = ROOT / ".github" / "agent" / "review-policy.json"


def load_policy() -> dict:
    with POLICY.open(encoding="utf-8") as handle:
        return json.load(handle)


def note_text(policy: dict) -> str:
    note = policy.get("note")
    return note.lower() if isinstance(note, str) else ""


class T3SeatsKey(unittest.TestCase):
    def test_key_is_present(self) -> None:
        self.assertIn("t3Seats", load_policy(), "review-policy.json has no t3Seats key")

    def test_key_is_the_positive_integer_one(self) -> None:
        seats = load_policy()["t3Seats"]
        self.assertIsInstance(seats, int, "t3Seats must be an integer, not a string or bool")
        self.assertNotIsInstance(seats, bool)
        self.assertEqual(seats, 1, "this repository admits exactly one reviewer login")

    def test_raising_the_count_requires_distinct_seat_logins(self) -> None:
        # The point of the key is that two seats need two logins; a policy that
        # asked for 2 while naming one login is the defect this issue fixes.
        policy = load_policy()
        if policy["t3Seats"] > 1:
            logins = policy.get("seatLogins")
            self.assertIsInstance(
                logins, list, "t3Seats > 1 requires seatLogins in the same write"
            )
            self.assertGreaterEqual(
                len(set(logins)),
                policy["t3Seats"],
                "seatLogins must name that many mutually distinct logins",
            )

    def test_version_was_advanced_with_the_new_key(self) -> None:
        policy = load_policy()
        self.assertIsInstance(policy.get("version"), int)
        self.assertGreaterEqual(policy["version"], 2, "bump version when the policy changes")


class RulingIsWrittenInTheNote(unittest.TestCase):
    def test_states_the_two_seat_floor_is_departed_deliberately(self) -> None:
        note = note_text(load_policy())
        self.assertIn("11.16", note)
        self.assertIn("floor", note)
        self.assertTrue(
            "deliberat" in note or "depart" in note,
            "the note must call this a deliberate departure from the floor",
        )

    def test_states_that_one_login_cannot_hold_two_seats(self) -> None:
        note = note_text(load_policy())
        self.assertIn("11.17", note)
        self.assertTrue(
            "distinct" in note or "different" in note,
            "seat independence comes from distinct logins, not one account twice",
        )

    def test_states_the_t3_merge_condition(self) -> None:
        note = note_text(load_policy())
        self.assertIn("seated", note)
        self.assertIn("security clear", note)
        self.assertIn("owner", note)

    def test_states_how_the_count_may_return_to_two(self) -> None:
        note = note_text(load_policy())
        self.assertIn("seatlogins", note)
        self.assertIn("distinct", note)


class SeatLoginsDoNotDrift(unittest.TestCase):
    def test_seat_logins_name_exactly_the_reviewers(self) -> None:
        # `seatLogins`, when present, is what the checker admits; a second list of
        # logins that drifts from `reviewers` would let the gate admit a login the
        # policy's own reviewer list does not name.
        policy = load_policy()
        self.assertIn("seatLogins", policy, "the seat must be named in a field, not implied")
        self.assertEqual(
            sorted(policy["seatLogins"]),
            sorted(policy["reviewers"]),
            "seatLogins must name exactly the reviewers admitted at this repository",
        )

    def test_adr_states_the_self_application_answer(self) -> None:
        # The policy file is the gate's input; the ADR is why it may say what it says.
        # A missing ADR, or one that is silent on a policy change clearing under the
        # policy it changes, is the gap this test keeps closed.
        adr = ROOT / "docs" / "decisions" / "0068-review-gate-t3-seats.md"
        self.assertTrue(adr.is_file(), "the t3Seats ruling has no ADR")
        body = adr.read_text(encoding="utf-8").lower()
        for phrase in ("## what \"seated\" means", "## who counts as a seat", "## self-application"):
            self.assertIn(phrase, body, f"the ADR does not answer {phrase!r}")
        self.assertIn("one-time", body, "the ADR must say the first application is a one-time event")


if __name__ == "__main__":
    unittest.main()
