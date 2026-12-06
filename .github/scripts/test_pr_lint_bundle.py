"""Unit tests for the `Bundle:` link rule (#478).

`Bundle:` links the cards a sprint-sized pull request carries, and it closes
nothing: the closing keyword stays `Fixes`. The two functions under test are
pure, so no test touches the network.
"""

from __future__ import annotations

import os
import unittest

# pr_lint reads these at import time; the gate runs the test from a flat temp
# directory, where the workflow's environment is the only source.
os.environ.setdefault("GITHUB_REPOSITORY", "HugoXK/latent")
os.environ.setdefault("PR", "1")

import pr_lint

BODY_HEAD = "## What and why\n\nChange.\n\nRan: the tests below.\nNot run: nothing.\n"


class BundleAccepted(unittest.TestCase):
    """A well-formed line links the cards without a `Refs` line (AC1)."""

    def test_two_three_and_four_cards(self) -> None:
        for line in ("Bundle: #12, #13", "Bundle: #12, #13, #14", "Bundle: #1, #2, #3, #4"):
            with self.subTest(line=line):
                self.assertIsNone(pr_lint.bundle_error(line))
                self.assertIsNone(pr_lint.link_error(line))

    def test_bundle_line_alone_satisfies_the_link_rule(self) -> None:
        body = "Bundle: #482, #474\n\n" + BODY_HEAD
        self.assertIsNone(pr_lint.link_error(body))

    def test_bundle_line_may_sit_beside_fixes(self) -> None:
        body = "Bundle: #482, #474\nFixes #482\n\n" + BODY_HEAD
        self.assertIsNone(pr_lint.link_error(body))


class BundleRejected(unittest.TestCase):
    """Every malformed shape fails and the message names the rule (AC2)."""

    def check(self, line: str, needle: str) -> None:
        problem = pr_lint.bundle_error(line)
        self.assertIsNotNone(problem, line)
        self.assertIn(needle, problem)
        self.assertIn("Bundle:", problem)
        # A malformed bundle line is reported instead of counting as a link.
        self.assertEqual(pr_lint.link_error(line), problem)

    def test_one_card(self) -> None:
        self.check("Bundle: #12", "2-4")

    def test_five_cards(self) -> None:
        self.check("Bundle: #1, #2, #3, #4, #5", "2-4")

    def test_repeated_card(self) -> None:
        self.check("Bundle: #12, #12", "repeats")

    def test_non_numeric_entry(self) -> None:
        self.check("Bundle: #12, #thirteen", '"#N"')

    def test_missing_comma(self) -> None:
        self.check("Bundle: #12 #13", "2-4")

    def test_a_second_bundle_line_is_validated_too(self) -> None:
        # #485 F1: `search` saw only the first line, so the second escaped the cap.
        body = "Bundle: #12, #13\nBundle: #1, #2, #3, #4, #5\n"
        problem = pr_lint.bundle_error(body)
        self.assertIsNotNone(problem)
        self.assertIn("2-4", problem)
        self.assertEqual(pr_lint.link_error(body), problem)

    def test_a_one_card_second_line_is_rejected(self) -> None:
        body = "Bundle: #12, #13\nBundle: #14\n"
        self.assertIn("2-4", pr_lint.bundle_error(body) or "")

    def test_a_repeat_across_two_lines_is_rejected(self) -> None:
        body = "Bundle: #12, #13\nBundle: #13, #14\n"
        self.assertIn("repeats", pr_lint.bundle_error(body) or "")


class BundleAcrossLines(unittest.TestCase):
    """Two valid lines may split the cards, as long as the total is still 2-4."""

    def test_two_lines_totalling_four_cards_pass(self) -> None:
        body = "Bundle: #1, #2\nBundle: #3, #4\n"
        self.assertIsNone(pr_lint.bundle_error(body))
        self.assertIsNone(pr_lint.link_error(body))


class LinkRuleUnchanged(unittest.TestCase):
    """The old shapes keep working, and a body with none still fails."""

    def test_fixes_refs_part_of_still_link(self) -> None:
        for line in ("Fixes #12", "Refs #12", "Part of #12", "No-issue: docs only"):
            with self.subTest(line=line):
                self.assertIsNone(pr_lint.link_error(line))

    def test_missing_link_is_reported_with_bundle_in_the_hint(self) -> None:
        problem = pr_lint.link_error("## What and why\n\nChange.\n")
        self.assertIsNotNone(problem)
        self.assertIn("Bundle:", problem)


if __name__ == "__main__":
    unittest.main()
