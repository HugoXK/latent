"""Regression tests for a fragment that opens with a list marker (#726).

`changelog.d/README.md` asks a fragment for "one or two sentences in the
imperative mood", but seventy-five of the fragments on `main` open with a
`- ` list marker. `fold()` prefixes its own `- **#N** — `, so the marker
reached `CHANGELOG.md` as a second dash:

    - **#170** — - `GET /v1/fragments` and `GET /v1/ideas` return a real ...

The doubled dash is cosmetic. The defect underneath is not: `bullet_of()`
returned the raw first line, so for a marker-led fragment it produced `"- X"`
while `published_bullets()` keys the changelog on `"X"`. `find_duplicate_bullet()`
could therefore never match a marker-led fragment against a published bullet,
and `find_duplicate_fragment()` could not see that `- X` and `X` in one fold
emit the same bullet.

`strip_leading_marker()` is now the single place both `fold()` and `bullet_of()`
read the first line through.

This is a new file rather than a change to a base test: `gate-tests` runs
`test-integrity.sh` first, which refuses any difference in a
`.github/scripts/test_*.py` that exists on the base, and new test files are the
supported route.
"""

from __future__ import annotations

import tempfile
import unittest
from pathlib import Path

import release

SHIPPED = "- **#186** — cli: one JSON envelope and one exit-code table (#186)"


def root_with(changelog: str, fragments: dict[str, str]) -> Path:
    root = Path(tempfile.mkdtemp())
    (root / "changelog.d").mkdir()
    (root / "CHANGELOG.md").write_text(changelog, encoding="utf-8")
    for name, body in fragments.items():
        (root / "changelog.d" / name).write_text(body, encoding="utf-8")
    return root


class LeadingMarkerTests(unittest.TestCase):
    def test_a_marker_led_fragment_folds_without_a_second_dash(self) -> None:
        root = root_with(
            "# Changelog\n\n## [Unreleased]\n",
            {"170-paging.added.md": "- `GET /v1/ideas` returns a real `next_cursor`\n"},
        )

        _, section, _ = release.prepare(root, "9.9.9", "2026-12-21")

        self.assertIn(
            "- **#170** — `GET /v1/ideas` returns a real `next_cursor`",
            section,
        )
        self.assertNotIn("— - ", section)

    def test_a_marker_less_fragment_folds_unchanged(self) -> None:
        root = root_with(
            "# Changelog\n\n## [Unreleased]\n",
            {"999.changed.md": "ci: refuse to publish a duplicated bullet (#999)\n"},
        )

        _, section, _ = release.prepare(root, "9.9.9", "2026-12-21")

        self.assertIn(
            "- **#999** — ci: refuse to publish a duplicated bullet (#999)",
            section,
        )

    def test_a_marker_led_fragment_repeating_a_published_bullet_is_refused(self) -> None:
        """The hole: `bullet_of()` carried the `- `, so this could never match."""
        root = root_with(
            f"# Changelog\n\n## [Unreleased]\n\n## [0.2.0] - 2026-11-20\n\n{SHIPPED}\n",
            {
                "186-envelope.changed.md": (
                    "- cli: one JSON envelope and one exit-code table (#186)\n"
                )
            },
        )

        with self.assertRaises(release.ReleaseError) as caught:
            release.prepare(root, "9.9.9", "2026-12-21")

        message = str(caught.exception)
        self.assertIn("186-envelope.changed.md", message)
        self.assertRegex(message, r"CHANGELOG\.md:\d+")

    def test_a_marker_led_and_a_marker_less_copy_in_one_fold_are_refused(self) -> None:
        root = root_with(
            "# Changelog\n\n## [Unreleased]\n",
            {
                "10.changed.md": "- cli: one JSON envelope and one exit-code table\n",
                "11.changed.md": "cli: one JSON envelope and one exit-code table\n",
            },
        )

        with self.assertRaises(release.ReleaseError) as caught:
            release.prepare(root, "9.9.9", "2026-12-21")

        self.assertIn("duplicate changelog bullet", str(caught.exception))

    def test_a_first_line_beginning_with_a_number_or_a_flag_is_untouched(self) -> None:
        for body, expected in (
            ("-5 °C is the lower bound\n", "- **#20** — -5 °C is the lower bound"),
            ("--force is refused\n", "- **#20** — --force is refused"),
            ("*not a marker* stays\n", "- **#20** — *not a marker* stays"),
        ):
            with self.subTest(body=body):
                root = root_with(
                    "# Changelog\n\n## [Unreleased]\n",
                    {"20.changed.md": body},
                )

                _, section, _ = release.prepare(root, "9.9.9", "2026-12-21")

                self.assertIn(expected, section)

    def test_a_star_marker_is_stripped_like_a_dash(self) -> None:
        root = root_with(
            "# Changelog\n\n## [Unreleased]\n",
            {"20.changed.md": "* store: keep the seal\n"},
        )

        _, section, _ = release.prepare(root, "9.9.9", "2026-12-21")

        self.assertIn("- **#20** — store: keep the seal", section)

    def test_a_line_that_is_only_a_marker_keeps_its_text(self) -> None:
        """Stripping must not turn a degenerate first line into an empty bullet."""
        self.assertEqual(release.strip_leading_marker("-"), "-")
        self.assertEqual(release.strip_leading_marker("- "), "- ")

    def test_a_marker_led_fragment_repeating_a_legacy_doubled_dash_bullet_is_refused(self) -> None:
        """The regression the first review round found.

        Three lines already in `CHANGELOG.md` (`:118`, `:600`, `:880`) are
        historical products of the doubled-dash bug: `BULLET_RE` captures their
        text with a leading `- `. At the round-one head, `bullet_of()` stripped
        the fragment side while `published_bullets()` kept the marker in the
        key, so a fragment repeating one of those sentences was no longer
        refused. Both sides must meet.
        """
        legacy = (
            "- Check the compiled iGEM brief as a Markdown document: "
            "`checkBriefDocument` now reports a missing or empty unknowns section"
        )
        root = root_with(
            f"# Changelog\n\n## [Unreleased]\n\n## [0.2.0] - 2026-11-20\n\n"
            f"- **#45** — - {legacy}\n",
            {f"45-brief.changed.md": f"- {legacy}\n"},
        )

        with self.assertRaises(release.ReleaseError) as caught:
            release.prepare(root, "9.9.9", "2026-12-21")

        message = str(caught.exception)
        self.assertIn("45-brief.changed.md", message)
        self.assertRegex(message, r"CHANGELOG\.md:\d+")

    def test_a_marker_less_fragment_repeating_a_legacy_doubled_dash_bullet_is_refused(self) -> None:
        legacy = (
            "Treat `~~~` fenced blocks as quoted material in the review gate: "
            "a PASS inside one no longer scores"
        )
        root = root_with(
            f"# Changelog\n\n## [Unreleased]\n\n## [0.2.0] - 2026-11-20\n\n"
            f"- **#140** — - {legacy}\n",
            {"140-review.changed.md": f"{legacy}\n"},
        )

        with self.assertRaises(release.ReleaseError) as caught:
            release.prepare(root, "9.9.9", "2026-12-21")

        message = str(caught.exception)
        self.assertIn("140-review.changed.md", message)
        self.assertRegex(message, r"CHANGELOG\.md:\d+")

    def test_a_published_clean_bullet_still_blocks_a_copy(self) -> None:
        """Stripping the published side must not weaken the clean-entry guard."""
        legacy = "cli: one JSON envelope and one exit-code table (#186)"
        root = root_with(
            f"# Changelog\n\n## [Unreleased]\n\n## [0.2.0] - 2026-11-20\n\n"
            f"- **#186** — {legacy}\n",
            {"186-copy.changed.md": f"- {legacy}\n"},
        )

        with self.assertRaises(release.ReleaseError):
            release.prepare(root, "9.9.9", "2026-12-21")

    def test_a_continuation_bullet_is_unchanged(self) -> None:
        root = root_with(
            "# Changelog\n\n## [Unreleased]\n",
            {"20.changed.md": "- store: keep the seal\n  - and the audit row\n"},
        )

        _, section, _ = release.prepare(root, "9.9.9", "2026-12-21")

        self.assertIn("- **#20** — store: keep the seal", section)
        self.assertIn("  - and the audit row", section)

    def test_bullet_of_returns_the_sentence_the_fold_emits(self) -> None:
        fragment = {"body": "-  cli:   one   JSON envelope\n"}

        self.assertEqual(
            release.bullet_of(fragment), "cli: one JSON envelope"
        )


if __name__ == "__main__":
    unittest.main()
