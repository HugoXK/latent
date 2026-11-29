"""A release PR must publish exactly the fold of the base branch's fragments.

On #126 the release PR's `CHANGELOG.md` lost the `**#94**` entry and the whole
Python suite stayed green, so CI would have published a changelog that silently
omitted shipped work. #120 closed the other direction (folding fragments for work
that has not shipped); this pins the release PR's own content.

The check can only run where both trees are visible: `gate-tests.sh` exports
`REPO_ROOT` (the head checkout) and `BASE_SHA` (the PR base), and the `gate-tests`
job checks out with `fetch-depth: 0`, so `git show` reads the base fragments
without touching the network.
"""

from __future__ import annotations

import difflib
import json
import os
import re
import subprocess
import unittest
from pathlib import Path

import release

REPO_ROOT = Path(os.environ.get("REPO_ROOT") or Path(__file__).resolve().parents[2])
BASE_SHA = (os.environ.get("BASE_SHA") or "").strip()
HEADING_RE = re.compile(r"^## \[([^\]]+)\][^\n]*?(\d{4}-\d{2}-\d{2})\s*$", re.MULTILINE)


def git(*args: str) -> str:
    completed = subprocess.run(
        ["git", "-C", str(REPO_ROOT), *args],
        capture_output=True,
        text=True,
        check=False,
    )
    if completed.returncode != 0:
        raise AssertionError(f"git {' '.join(args)} failed: {completed.stderr.strip()}")
    return completed.stdout


def base_fragment_names(sha: str) -> list[str]:
    """Top-level fragment names on the base branch (the release PR deletes them)."""
    listing = git("ls-tree", "--name-only", f"{sha}:changelog.d")
    return sorted(
        name
        for name in listing.splitlines()
        if name.endswith(".md") and name != "README.md"
    )


def head_fragment_names() -> list[str]:
    directory = REPO_ROOT / "changelog.d"
    if not directory.is_dir():
        return []
    return sorted(path.name for path in directory.glob("*.md") if path.name != "README.md")


class ReleaseFoldTests(unittest.TestCase):
    def test_the_release_pr_matches_the_fold_of_the_base_fragments(self) -> None:
        self.assertTrue(
            BASE_SHA,
            "BASE_SHA is required; run this through .github/scripts/gate-tests.sh",
        )

        base_names = base_fragment_names(BASE_SHA)
        head_names = head_fragment_names()
        if not base_names or head_names:
            reason = (
                "not a release PR: "
                f"base has {len(base_names)} top-level fragment(s), head has {len(head_names)}"
            )
            print(f"release fold: {reason}; nothing to verify")
            self.skipTest(reason)

        fragments: list[dict] = []
        for name in base_names:
            match = release.FRAGMENT_RE.match(name)
            self.assertIsNotNone(match, f"unrecognised base fragment name: {name}")
            body = git("show", f"{BASE_SHA}:changelog.d/{name}").strip()
            self.assertTrue(body, f"empty base fragment: {name}")
            fragments.append(
                {
                    "path": None,
                    "issue": int(match.group(1)),
                    "type": match.group(2),
                    "body": body,
                }
            )

        head_changelog = (REPO_ROOT / "CHANGELOG.md").read_text(encoding="utf-8")
        version = json.loads(
            (REPO_ROOT / "package.json").read_text(encoding="utf-8")
        )["version"]
        headings = {
            match.group(1): match.group(2) for match in HEADING_RE.finditer(head_changelog)
        }
        self.assertIn(
            version,
            headings,
            f"the head CHANGELOG.md has no '## [{version}] - <date>' section",
        )
        date = headings[version]

        recomputed = release.fold(fragments, version, date)
        expected = recomputed.split("\n", 1)[1].strip("\n")
        actual = release.extract_notes(head_changelog, version).strip("\n")
        if actual != expected:
            diff = "\n".join(
                difflib.unified_diff(
                    expected.splitlines(),
                    actual.splitlines(),
                    fromfile=f"fold of {BASE_SHA} fragments",
                    tofile="head CHANGELOG.md",
                    lineterm="",
                )
            )
            self.fail(f"the release PR changelog differs from the recomputed fold:\n{diff}")

        still_there = [
            name for name in base_names if (REPO_ROOT / "changelog.d" / name).exists()
        ]
        self.assertEqual(
            still_there, [], f"the release PR left fragments at the head: {still_there}"
        )


if __name__ == "__main__":
    unittest.main()
