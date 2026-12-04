"""Release-input coverage the gate tests must not be widened in place to get.

`.github/scripts/test_release.py` is a base gate test: `test-integrity.sh` rejects
an edit to it, because a widening PR could weaken an assertion. The two behaviours
below are new, so they live in a new file rather than editing that one (#323).
"""

from __future__ import annotations

import json
import tempfile
import unittest
from pathlib import Path

import release


class FragmentNameTests(unittest.TestCase):
    def test_read_fragments_accepts_an_issue_slug_name(self) -> None:
        # The board writes `<issue>-<slug>.<type>.md` (159-core.changed.md) beside
        # the older `<issue>.<type>.md`. Both name an issue; refusing the slug form
        # meant no weekly release could fold changelog.d at all.
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            (root / "159-core.changed.md").write_text("changed: x", encoding="utf-8")
            (root / "160.fixed.md").write_text("fixed: y", encoding="utf-8")
            fragments = release.read_fragments(root)
            self.assertEqual([f["issue"] for f in fragments], [159, 160])

    def test_read_fragments_still_rejects_a_name_without_an_issue(self) -> None:
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            (root / "core.changed.md").write_text("changed: x", encoding="utf-8")
            with self.assertRaises(release.ReleaseError):
                release.read_fragments(root)


class FoldLinkTests(unittest.TestCase):
    def test_inline_links_are_rebased_for_a_root_level_changelog(self) -> None:
        # A fragment lives in changelog.d/, so `../docs/x` is right there; once
        # folded into a root CHANGELOG.md the same link resolves above the
        # repository. The v0.2.0 fold published exactly that and `spec` failed.
        section = release.fold(
            [
                {
                    "path": Path("7.added.md"),
                    "issue": 7,
                    "type": "added",
                    "body": (
                        "added: spend accounting\n\nDecision: "
                        "[ADR 0035](../docs/decisions/0035-spend-accounting.md)."
                    ),
                }
            ],
            "0.3.0",
            "2026-11-27",
        )
        self.assertIn("(docs/decisions/0035-spend-accounting.md)", section)
        self.assertNotIn("(../docs/", section)


class OpenApiVersionTests(unittest.TestCase):
    def test_write_moves_the_openapi_info_version_with_the_packages(self) -> None:
        # #153: `apps/server` asserts the spec's info.version equals the root
        # package version, so a release that moved package.json and left the spec
        # behind made the release pull request red.
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            (root / "changelog.d").mkdir()
            (root / "changelog.d" / "9.changed.md").write_text(
                "changed: a thing", encoding="utf-8"
            )
            (root / "CHANGELOG.md").write_text(
                "# Changelog\n\n## [Unreleased]\n", encoding="utf-8"
            )
            (root / "package.json").write_text(
                json.dumps({"name": "root", "version": "0.2.0"}), encoding="utf-8"
            )
            (root / "openapi").mkdir()
            spec = root / "openapi" / "latent.openapi.json"
            spec.write_text(
                json.dumps({"openapi": "3.1.0", "info": {"version": "0.2.0"}}),
                encoding="utf-8",
            )

            _, changed = release.write(root, "0.3.0", "2026-12-04")

            self.assertIn(spec, changed)
            self.assertEqual(
                json.loads(spec.read_text(encoding="utf-8"))["info"]["version"],
                "0.3.0",
            )


if __name__ == "__main__":
    unittest.main()
