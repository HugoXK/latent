"""The repository's real `changelog.d/` must parse the way the fold reads it.

`#724`: five fragments on `main` — `170.duplicate-headers.fixed.md`,
`170.paging.added.md`, `192a.changed.md`, `192b.changed.md`,
`192c.changed.md` — failed `FRAGMENT_RE`, whose optional middle segment must
start with a hyphen, so `release.py --write` refused the tree and no release of
any version could be prepared. Every test in this directory builds its own
temporary `changelog.d/`, and the one test that does read the real directory,
`test_release_fold_matches_base_fragments.py`, only asserts after deciding the
PR is a release PR (a version bump) and skips otherwise. The real names were
therefore never checked on an ordinary PR, and a bad one waited for a release
attempt to be discovered.

This test calls `read_fragments` — exactly what `--write` runs — on exactly the
directory it reads, on every PR. It fails on any name the fold would refuse, and
on any empty body, before the release workflow does.

Red at base `35d71e2` (`ReleaseError: unexpected changelog fragment:
170.duplicate-headers.fixed.md`), green at the head of the rename pull request.

New file rather than an edit: `gate-tests` runs `test-integrity.sh`, which
refuses any difference in a `.github/scripts/test_*.py` that exists on the base,
and new test files are the supported route.
"""

from __future__ import annotations

import os
import unittest
from pathlib import Path

import release

REPO_ROOT = Path(os.environ.get("REPO_ROOT") or Path(__file__).resolve().parents[2])


class RepositoryFragmentTests(unittest.TestCase):
    def test_the_repositorys_real_fragments_all_match_the_fold(self) -> None:
        directory = REPO_ROOT / "changelog.d"
        if not directory.is_dir():
            self.fail(
                f"no changelog.d under {REPO_ROOT}: run from the repository root, "
                "or through gate-tests.sh, which exports REPO_ROOT"
            )

        fragments = release.read_fragments(directory)

        self.assertTrue(
            fragments, "changelog.d holds no fragments for the next release to fold"
        )


if __name__ == "__main__":
    unittest.main()
