"""Regression tests for the fold refusing two fragments that repeat a bullet (#401).

`#391` asked the fold to compare a fragment's bullet with what `CHANGELOG.md`
already carries *and* with the other fragments in the same fold. `#399` shipped
the first half only (`test_release_duplicate_bullet.py`), so two fragments
carrying the same first line folded into two identical bullets — and because
`CHANGELOG.md` is append-only, that duplicate became permanent history the
shipped guard could not see afterwards.

`prepare()` now also compares the fragments it is about to fold with each other,
per type, and refuses before the changelog is written, the versions are bumped
or a fragment is deleted.

Note on the shape of a real duplicate: the guard compares the *emitted bullet*
(`bullet_of`, the body's first line after link rebasing and whitespace
collapsing) — the `- **#N** —` prefix is not part of it — after dropping a
trailing `(#N)` pull-request reference (`bullet_key`). The convention is
`title (#<pull request>)`, so two fragments carrying one sentence with two
different references render the same sentence twice; that is the case #401
accepts, and ignoring the trailing reference is the narrowest normalisation that
catches it. Everything before the reference must still match, so a reworded
bullet still folds.

This is a new file rather than a change to a base test: `gate-tests` runs
`test-integrity.sh` first, which refuses any difference in a
`.github/scripts/test_*.py` that exists on the base, and new test files are the
supported route.
"""

from __future__ import annotations

import json
import tempfile
import unittest
from pathlib import Path

import release

SENTENCE = "ci: refuse a duplicated changelog bullet"
BULLET = f"{SENTENCE} (#401)"
SHIPPED = "- **#186** — cli: one JSON envelope and one exit-code table (#186)"


def root_with(changelog: str, fragments: dict[str, str]) -> Path:
    root = Path(tempfile.mkdtemp())
    (root / "changelog.d").mkdir()
    (root / "CHANGELOG.md").write_text(changelog, encoding="utf-8")
    for name, body in fragments.items():
        path = root / "changelog.d" / name
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text(body, encoding="utf-8")
    return root


class DuplicateFragmentsTests(unittest.TestCase):
    def test_two_same_type_fragments_with_one_sentence_are_refused(self) -> None:
        """One issue, two fragment files, the same first line."""
        root = root_with(
            "# Changelog\n\n## [Unreleased]\n",
            {
                "401.fixed.md": f"{BULLET}\n",
                "401-dupe.fixed.md": f"{BULLET}\n",
            },
        )

        with self.assertRaises(release.ReleaseError) as caught:
            release.prepare(root, "9.9.9", "2026-12-05")

        message = str(caught.exception)
        self.assertIn("changelog.d/401-dupe.fixed.md", message)
        self.assertIn("changelog.d/401.fixed.md", message)
        self.assertIn(BULLET, message)
        self.assertNotIn("release:", message)

    def test_the_same_sentence_with_two_pull_request_refs_is_refused(self) -> None:
        """#401's repro: one sentence, two files, each naming its own request."""
        root = root_with(
            "# Changelog\n\n## [Unreleased]\n",
            {
                "901.fixed.md": f"{SENTENCE} (#901)\n",
                "902.fixed.md": f"{SENTENCE} (#902)\n",
            },
        )

        with self.assertRaises(release.ReleaseError) as caught:
            release.prepare(root, "9.9.9", "2026-12-05")

        message = str(caught.exception)
        self.assertIn("in changelog.d/902.fixed.md:", message)
        self.assertIn("repeats changelog.d/901.fixed.md", message)
        self.assertIn(f"{SENTENCE} (#902)", message)

    def test_two_issues_with_the_same_sentence_are_refused(self) -> None:
        """The bullet text carries no issue number of its own."""
        root = root_with(
            "# Changelog\n\n## [Unreleased]\n",
            {
                "901.fixed.md": f"{SENTENCE}\n",
                "902.fixed.md": f"{SENTENCE}\n",
            },
        )

        with self.assertRaises(release.ReleaseError) as caught:
            release.prepare(root, "9.9.9", "2026-12-05")

        self.assertIn("901.fixed.md", str(caught.exception))
        self.assertIn("902.fixed.md", str(caught.exception))

    def test_the_named_pair_is_deterministic(self) -> None:
        """The earlier fragment is earlier by path, whatever the dict order is."""
        root = root_with(
            "# Changelog\n\n## [Unreleased]\n",
            {
                "902.fixed.md": f"{SENTENCE}\n",
                "901.fixed.md": f"{SENTENCE}\n",
            },
        )

        with self.assertRaises(release.ReleaseError) as caught:
            release.prepare(root, "9.9.9", "2026-12-05")

        message = str(caught.exception)
        self.assertIn("in changelog.d/902.fixed.md:", message)
        self.assertIn("repeats changelog.d/901.fixed.md", message)

    def test_whitespace_inside_the_bullet_still_collides(self) -> None:
        root = root_with(
            "# Changelog\n\n## [Unreleased]\n",
            {
                "901.fixed.md": f"{SENTENCE}\n",
                "902.fixed.md": f"{SENTENCE.replace(' ', '   ', 1)}\n",
            },
        )

        with self.assertRaises(release.ReleaseError):
            release.prepare(root, "9.9.9", "2026-12-05")

    def test_a_pair_differing_by_one_word_folds(self) -> None:
        root = root_with(
            "# Changelog\n\n## [Unreleased]\n",
            {
                "901.fixed.md": f"{SENTENCE}\n",
                "902.fixed.md": f"{SENTENCE} twice\n",
            },
        )

        fragments, section, _ = release.prepare(root, "9.9.9", "2026-12-05")

        self.assertEqual(len(fragments), 2)
        self.assertIn(f"- **#901** — {SENTENCE}", section)
        self.assertIn(f"- **#902** — {SENTENCE} twice", section)

    def test_the_same_line_in_two_different_types_folds(self) -> None:
        """A `changed` and a `fixed` bullet land under different headings."""
        root = root_with(
            "# Changelog\n\n## [Unreleased]\n",
            {
                "901.fixed.md": f"{SENTENCE}\n",
                "903.changed.md": f"{SENTENCE}\n",
            },
        )

        fragments, section, _ = release.prepare(root, "9.9.9", "2026-12-05")

        self.assertEqual(len(fragments), 2)
        self.assertIn("### Changed", section)
        self.assertIn("### Fixed", section)

    def test_a_fragment_under_pending_does_not_collide(self) -> None:
        """`prepare()` reads top-level `changelog.d/*.md` only; `pending/` is later."""
        root = root_with(
            "# Changelog\n\n## [Unreleased]\n",
            {
                "901.fixed.md": f"{SENTENCE}\n",
                "pending/902.fixed.md": f"{SENTENCE}\n",
            },
        )

        fragments, section, _ = release.prepare(root, "9.9.9", "2026-12-05")

        self.assertEqual(len(fragments), 1)
        self.assertNotIn("#902", section)

    def test_write_refuses_before_writing_bumping_or_deleting(self) -> None:
        root = root_with(
            "# Changelog\n\n## [Unreleased]\n",
            {
                "901.fixed.md": f"{SENTENCE}\n",
                "902.fixed.md": f"{SENTENCE}\n",
            },
        )
        (root / "package.json").write_text(
            json.dumps({"name": "latent", "version": "1.0.0"}, indent=2) + "\n",
            encoding="utf-8",
        )
        before = (root / "CHANGELOG.md").read_text(encoding="utf-8")

        with self.assertRaises(release.ReleaseError):
            release.write(root, "9.9.9", "2026-12-05")

        self.assertEqual((root / "CHANGELOG.md").read_text(encoding="utf-8"), before)
        self.assertEqual(
            json.loads((root / "package.json").read_text(encoding="utf-8"))["version"],
            "1.0.0",
        )
        self.assertTrue((root / "changelog.d" / "901.fixed.md").exists())
        self.assertTrue((root / "changelog.d" / "902.fixed.md").exists())

    def test_the_published_changelog_check_still_comes_first(self) -> None:
        """A pair that also repeats shipped history names the changelog, not the pair."""
        root = root_with(
            f"# Changelog\n\n## [Unreleased]\n\n{SHIPPED}\n",
            {
                "901.changed.md": "cli: one JSON envelope and one exit-code table (#186)\n",
                "902.changed.md": "cli: one JSON envelope and one exit-code table (#186)\n",
            },
        )

        with self.assertRaises(release.ReleaseError) as caught:
            release.prepare(root, "9.9.9", "2026-12-05")

        message = str(caught.exception)
        self.assertRegex(message, r"CHANGELOG\.md:\d+")
        self.assertIn("901.changed.md", message)


if __name__ == "__main__":
    unittest.main()
