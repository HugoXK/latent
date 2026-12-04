"""Regression tests for how `release.fold` rewrites links into the root changelog.

A changelog fragment lives in `changelog.d/`, one level below the repository
root, so a link to `../docs/x` is correct in the fragment. `fold` copied it
verbatim into a root-level `CHANGELOG.md`, where that same link resolves above
the repository and the `spec` check rejects it (#371). `fold` now rebases those
links by one level.

This is a new file rather than a change to a base test: `gate-tests` runs
`test-integrity.sh` first, which refuses any difference in a `.github/scripts/test_*.py`
that exists on the base, and new test files are the supported route.
"""

from __future__ import annotations

import unittest
from pathlib import Path

import release


def fragment(issue: int, kind: str, body: str) -> dict:
    return {"path": Path(f"{issue}.{kind}.md"), "issue": issue, "type": kind, "body": body}


class FoldLinkTests(unittest.TestCase):
    def test_links_are_rebased_for_a_root_level_changelog(self) -> None:
        section = release.fold(
            [
                fragment(
                    7,
                    "added",
                    "added: spend accounting\n\nDecision: [ADR 0035](../docs/decisions/0035-spend-accounting.md).",
                )
            ],
            "0.3.0",
            "2026-11-27",
        )
        self.assertIn("(docs/decisions/0035-spend-accounting.md)", section)
        self.assertNotIn("(../docs/", section)

    def test_a_fragment_without_relative_links_is_unchanged(self) -> None:
        body = "fixed: a bug\n\nSee [review](../docs/review.md) and [issue](https://example.invalid/1)."
        section = release.fold([fragment(8, "fixed", body)], "0.3.0", "2026-11-27")
        self.assertIn("(docs/review.md)", section)
        self.assertIn("(https://example.invalid/1)", section)


if __name__ == "__main__":
    unittest.main()
