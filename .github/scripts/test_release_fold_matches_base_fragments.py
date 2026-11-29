"""A release PR must publish exactly the fold of the base branch's fragments.

On #126 the release PR's `CHANGELOG.md` lost the `**#94**` entry and the whole
Python suite stayed green, so CI would have published a changelog that silently
omitted shipped work. #120 closed the other direction (folding fragments for work
that has not shipped); this pins the release PR's own content.

The shape is detected from the version bump, because bumping `package.json` is
what `release.py --write` mechanically does. Detecting "base has fragments and
head has none" instead would make a leftover fragment — the exact defect this
check exists to catch — look like "not a release PR".

The check can only run where both trees are visible: `gate-tests.sh` exports
`REPO_ROOT` (the head checkout) and `BASE_SHA` (the PR base), and the `gate-tests`
job checks out with `fetch-depth: 0`, so `git show` reads the base without a
network fetch.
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


def read_version(tree: str | None = None) -> str:
    if tree is None:
        text = (REPO_ROOT / "package.json").read_text(encoding="utf-8")
    else:
        text = git("show", f"{tree}:package.json")
    return json.loads(text)["version"]


def base_fragment_names(sha: str) -> list[str]:
    """Top-level fragment names on the base branch (a release PR deletes them)."""
    listing = git("ls-tree", "--name-only", f"{sha}:changelog.d")
    return sorted(
        name
        for name in listing.splitlines()
        if name.endswith(".md") and name != "README.md"
    )


def head_fragment_files() -> list[Path]:
    directory = REPO_ROOT / "changelog.d"
    if not directory.is_dir():
        return []
    return sorted(path for path in directory.glob("*.md") if path.name != "README.md")


def is_release_pr(base_sha: str) -> tuple[bool, str]:
    """A release PR is one that bumps `package.json`, as `release.py --write` does."""
    head_version = read_version()
    base_version = read_version(base_sha)
    if head_version == base_version:
        return False, f"not a release PR: package.json version unchanged at {head_version}"
    return True, f"release PR: {base_version} -> {head_version}"


class ReleaseFoldTests(unittest.TestCase):
    def test_the_release_pr_matches_the_fold_of_the_base_fragments(self) -> None:
        if not BASE_SHA:
            self.skipTest(
                "BASE_SHA is not set; run this through .github/scripts/gate-tests.sh"
            )

        is_release, reason = is_release_pr(BASE_SHA)
        if not is_release:
            print(f"release fold: {reason}; nothing to verify")
            self.skipTest(reason)

        base_names = base_fragment_names(BASE_SHA)
        fragments: list[dict] = []
        for name in base_names:
            match = release.FRAGMENT_RE.match(name)
            self.assertIsNotNone(match, f"unrecognised base fragment name: {name}")
            body = git("show", f"{BASE_SHA}:changelog.d/{name}").strip()
            self.assertTrue(body, f"empty base fragment: {name}")
            fragments.append(
                {
                    "name": name,
                    "path": None,
                    "issue": int(match.group(1)),
                    "type": match.group(2),
                    "body": body,
                }
            )

        version = read_version()
        head_changelog = (REPO_ROOT / "CHANGELOG.md").read_text(encoding="utf-8")
        headings = {
            match.group(1): match.group(2) for match in HEADING_RE.finditer(head_changelog)
        }
        self.assertIn(
            version,
            headings,
            f"the release PR has no '## [{version}] - <date>' section in CHANGELOG.md",
        )
        date = headings[version]

        leftover = [
            name for name in base_names if (REPO_ROOT / "changelog.d" / name).exists()
        ]
        self.assertEqual(
            leftover,
            [],
            f"the release PR left base fragments at the head: {leftover}",
        )

        bodies = {fragment["body"]: fragment["name"] for fragment in fragments}
        renamed = []
        for path in head_fragment_files():
            body = path.read_text(encoding="utf-8").strip()
            if body in bodies:
                renamed.append(f"{path.name} is a renamed copy of base {bodies[body]}")
        self.assertEqual(
            renamed,
            [],
            "the release PR renamed a base fragment instead of folding it: "
            + "; ".join(renamed),
        )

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


if __name__ == "__main__":
    unittest.main()
