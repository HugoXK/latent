"""#391: a fragment whose bullet already shipped must fail the fold, not repeat it.

`#331` added `changelog.d/186-envelope.changed.md`, whose first line was
byte-identical to the `#186` bullet already released at `CHANGELOG.md:514`. The
fold wrote it again and every guard stayed green, because nothing compared a
fragment with the changelog it was about to extend. These tests pin that
comparison: it runs in `prepare()`, so `--version` and `--write` both refuse
before `CHANGELOG.md`, the versions or the fragments are touched.

`test_release.py` is frozen by `test-integrity.sh`, which is why this is a new
file rather than more cases in that one.
"""

from __future__ import annotations

import os
import tempfile
import unittest
from pathlib import Path

import release

# `gate-tests.sh` runs these from a flat temp dir, so a repository file must not
# be resolved from `__file__`; it exports `REPO_ROOT` for exactly that.
REPO_ROOT = Path(
    os.environ.get("REPO_ROOT")
    or os.environ.get("GITHUB_WORKSPACE")
    or Path(__file__).resolve().parents[2]
)

RELEASED = """# Changelog

## [0.2.0] - 2026-11-30

### Changed

- **#186** — cli: one JSON envelope and one exit-code table (#186)

### Added

- **#16** — eval: run a whole replay suite and write the aggregate report
"""


# The fragment from `#331` (`c74a922a`), verbatim: 14 lines whose first line is
# byte-identical to the title released at `CHANGELOG.md:514`. Embedded rather
# than fetched so this suite needs no token and no network.
FRAGMENT_331 = """cli: one JSON envelope and one exit-code table (#186)

Output had 19 hand-built payloads and eight `process.exit` numbers guessed from
the exception type. Every command now answers one success envelope
(`{ok, command, data}`) and one failure envelope
(`{ok:false, command, error:{code, message, details?}}` on stderr with an empty
stdout); the three document commands (`brief`, `spec`, `ledger export`) still
print their document, and `--json` asks for the envelope instead. The codes map
to exit statuses through a single `EXIT_BY_CODE` table (`2` not found, `3`
blocked), so a refusal is `FRAGMENT_IN_USE`, `INVALID_REPLAY_CASE`,
`CONSTRAINT_BLOCKED`, `SPEC_BLOCKED` or `BRIEF_BLOCKED` instead of a payload
shaped like a result; `4` and `5` stay documented as planned (#164, #179).
`HELP` and `docs/api.md` carry the exit-code table and the per-command
`--json` rows, and `apps/cli/test/cli.test.ts` pins every command in `HELP`.
"""


def make_root(directory: Path, fragments: dict[str, str], changelog: str = RELEASED) -> Path:
    root = directory
    (root / "CHANGELOG.md").write_text(changelog, encoding="utf-8")
    (root / "changelog.d").mkdir()
    for name, body in fragments.items():
        (root / "changelog.d" / name).write_text(body, encoding="utf-8")
    return root


class DuplicateBulletTests(unittest.TestCase):
    def test_a_released_bullet_repeated_in_a_fragment_is_refused(self) -> None:
        with tempfile.TemporaryDirectory() as directory:
            root = make_root(
                Path(directory),
                {
                    "186-envelope.changed.md": (
                        "cli: one JSON envelope and one exit-code table (#186)\n"
                        "\n"
                        "Every command answers one shape.\n"
                    )
                },
            )
            with self.assertRaises(release.ReleaseError) as caught:
                release.prepare(root, "9.9.9", "2026-12-05")
            message = str(caught.exception)
            self.assertIn("duplicate changelog bullet in changelog.d/186-envelope.changed.md", message)
            self.assertIn('"cli: one JSON envelope and one exit-code table (#186)"', message)
            released_line = RELEASED.splitlines().index(
                "- **#186** — cli: one JSON envelope and one exit-code table (#186)"
            ) + 1
            self.assertIn(f"already at CHANGELOG.md:{released_line}", message)

    def test_write_refuses_before_touching_the_tree(self) -> None:
        with tempfile.TemporaryDirectory() as directory:
            root = make_root(
                Path(directory),
                {
                    "186-envelope.changed.md": (
                        "cli: one JSON envelope and one exit-code table (#186)\n"
                    )
                },
            )
            changelog = (root / "CHANGELOG.md").read_text(encoding="utf-8")
            fragment = root / "changelog.d" / "186-envelope.changed.md"
            with self.assertRaises(release.ReleaseError):
                release.write(root, "9.9.9", "2026-12-05")
            self.assertEqual(
                (root / "CHANGELOG.md").read_text(encoding="utf-8"),
                changelog,
                "a refused fold must not rewrite the changelog",
            )
            self.assertTrue(fragment.exists(), "a refused fold must not delete the fragment")
            self.assertFalse(
                (root / "package.json").exists(),
                "a refused fold must not bump a version",
            )

    def test_two_fragments_with_the_same_bullet_are_refused(self) -> None:
        with tempfile.TemporaryDirectory() as directory:
            root = make_root(
                Path(directory),
                {
                    "401.fixed.md": "cli: the interview stops cleanly on EOF\n",
                    "402.fixed.md": "cli: the interview stops cleanly on EOF\n",
                },
            )
            with self.assertRaises(release.ReleaseError) as caught:
                release.prepare(root, "9.9.9", "2026-12-05")
            message = str(caught.exception)
            self.assertIn("duplicate changelog bullet in changelog.d/402.fixed.md", message)
            self.assertIn("is also in changelog.d/401.fixed.md", message)

    def test_a_leading_list_marker_does_not_hide_the_same_bullet(self) -> None:
        # The fold keeps the `- ` a fragment body starts with, so a fragment that
        # writes the bullet as a list item must still be recognised as a repeat.
        with tempfile.TemporaryDirectory() as directory:
            root = make_root(
                Path(directory),
                {
                    "186-envelope.changed.md": (
                        "-  cli: one JSON envelope and one exit-code table (#186)\n"
                    )
                },
            )
            with self.assertRaises(release.ReleaseError):
                release.prepare(root, "9.9.9", "2026-12-05")

    def test_a_distinct_bullet_still_folds(self) -> None:
        with tempfile.TemporaryDirectory() as directory:
            root = make_root(
                Path(directory),
                {"403.fixed.md": "cli: the fold refuses a repeated bullet (#403)\n"},
            )
            fragments, section, updated = release.prepare(root, "9.9.9", "2026-12-05")
            self.assertEqual(len(fragments), 1)
            self.assertIn("- **#403** — cli: the fold refuses a repeated bullet (#403)", section)
            self.assertIn("## [9.9.9] - 2026-12-05", updated)

    def test_an_unreleased_fragment_that_repeats_another_is_named_by_path(self) -> None:
        with tempfile.TemporaryDirectory() as directory:
            root = make_root(
                Path(directory),
                {
                    "16.added.md": "eval: the fold refuses a repeated bullet\n",
                    "17.added.md": "eval: the fold refuses a repeated bullet\n",
                },
            )
            with self.assertRaises(release.ReleaseError) as caught:
                release.prepare(root, "9.9.9", "2026-12-05")
            message = str(caught.exception)
            self.assertIn("changelog.d/17.added.md", message)
            self.assertIn("is also in changelog.d/16.added.md", message)

    def test_the_real_331_fragment_is_refused_by_the_real_changelog(self) -> None:
        # The live case, not a mock: the repository's own `CHANGELOG.md` and the
        # fragment `#331` opened, through `write()` so the refusal is pinned
        # before the changelog write, the version bumps and the deletion.
        changelog = REPO_ROOT / "CHANGELOG.md"
        self.assertTrue(changelog.exists(), f"repository changelog missing at {changelog}")
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            (root / "CHANGELOG.md").write_text(changelog.read_text(encoding="utf-8"), encoding="utf-8")
            (root / "changelog.d").mkdir()
            fragment = root / "changelog.d" / "186-envelope.changed.md"
            fragment.write_text(FRAGMENT_331, encoding="utf-8")
            before = fragment.read_bytes()
            with self.assertRaises(release.ReleaseError) as caught:
                release.write(root, "9.9.9", "2026-12-05")
            message = str(caught.exception)
            self.assertIn("duplicate changelog bullet in changelog.d/186-envelope.changed.md", message)
            self.assertIn('"cli: one JSON envelope and one exit-code table (#186)"', message)
            self.assertRegex(message, r"already at CHANGELOG\.md:\d+")
            self.assertEqual(
                fragment.read_bytes(),
                before,
                "a refused fold must not delete the fragment",
            )
            self.assertFalse(
                (root / "package.json").exists(),
                "a refused fold must not bump a version",
            )


if __name__ == "__main__":
    unittest.main()
