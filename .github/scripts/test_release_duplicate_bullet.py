"""Regression tests for the fold refusing a bullet that is already published (#391).

`release.prepare()` folds top-level `changelog.d/` fragments into a new
`## [x]` section and never compared them with what `CHANGELOG.md` already
carries. `#331` (closed unmerged) shipped a fragment whose first line was
byte-identical to the released v0.2.0 `#186` bullet, so the fold would have
published the same bullet twice and every guard stayed green. `prepare()` now
compares each fragment's emitted bullet — after link rebasing and whitespace
collapsing — against every bullet in the changelog, and refuses before the
changelog is written, the versions are bumped or a fragment is deleted.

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


class DuplicateBulletTests(unittest.TestCase):
    def test_a_repeated_bullet_is_refused_before_anything_is_written(self) -> None:
        root = root_with(
            f"# Changelog\n\n## [Unreleased]\n\n## [0.2.0] - 2026-11-20\n\n{SHIPPED}\n",
            {"186-envelope.changed.md": "cli: one JSON envelope and one exit-code table (#186)\n"},
        )
        before = (root / "CHANGELOG.md").read_text(encoding="utf-8")

        with self.assertRaises(release.ReleaseError) as caught:
            release.prepare(root, "9.9.9", "2026-12-05")

        message = str(caught.exception)
        self.assertIn("186-envelope.changed.md", message)
        self.assertRegex(message, r"CHANGELOG\.md:\d+")
        self.assertIn(SHIPPED.split(" — ", 1)[1], message)
        self.assertEqual((root / "CHANGELOG.md").read_text(encoding="utf-8"), before)

    def test_write_refuses_and_keeps_the_fragment(self) -> None:
        root = root_with(
            f"# Changelog\n\n## [Unreleased]\n\n## [0.2.0] - 2026-11-20\n\n{SHIPPED}\n",
            {"186-envelope.changed.md": "cli: one JSON envelope and one exit-code table (#186)\n"},
        )
        before = (root / "CHANGELOG.md").read_text(encoding="utf-8")

        with self.assertRaises(release.ReleaseError):
            release.write(root, "9.9.9", "2026-12-05")

        self.assertEqual((root / "CHANGELOG.md").read_text(encoding="utf-8"), before)
        self.assertTrue((root / "changelog.d" / "186-envelope.changed.md").exists())

    def test_the_comparison_collapses_whitespace_inside_the_bullet(self) -> None:
        # The bullet is fold's first body line (`release.fold` emits
        # `body_lines[0]`), so the comparison normalises runs of spaces inside
        # that line. A *wrapped* fragment emits a truncated bullet by the same
        # rule, which this card does not change.
        root = root_with(
            f"# Changelog\n\n## [Unreleased]\n\n{SHIPPED}\n",
            {"186-envelope.changed.md": "cli:   one JSON envelope and one exit-code table (#186)\n"},
        )
        with self.assertRaises(release.ReleaseError):
            release.prepare(root, "9.9.9", "2026-12-05")

    def test_a_new_bullet_still_folds(self) -> None:
        root = root_with(
            "# Changelog\n\n## [Unreleased]\n",
            {"999.changed.md": "ci: refuse to publish a duplicated changelog bullet (#999)\n"},
        )

        fragments, section, updated = release.prepare(root, "9.9.9", "2026-12-05")

        self.assertEqual(len(fragments), 1)
        self.assertIn("## [9.9.9] - 2026-12-05", section)
        self.assertIn("- **#999** — ci: refuse to publish a duplicated changelog bullet (#999)", section)
        self.assertIn("## [9.9.9] - 2026-12-05", updated)

    def test_a_retitled_copy_is_out_of_scope(self) -> None:
        """The guard matches the bullet line, not its meaning (card 非目标)."""
        root = root_with(
            f"# Changelog\n\n## [Unreleased]\n\n{SHIPPED}\n",
            {"186-envelope.changed.md": "cli: the same change, worded differently (#186)\n"},
        )

        fragments, _, _ = release.prepare(root, "9.9.9", "2026-12-05")

        self.assertEqual(len(fragments), 1)


if __name__ == "__main__":
    unittest.main()
