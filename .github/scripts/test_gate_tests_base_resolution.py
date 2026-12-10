"""`#632`: `gate-tests.sh` must resolve a base sha when CI hands it an empty one.

`ci.yml` passes `BASE_SHA: ${{ github.event.pull_request.base.sha || github.event.before }}`.
On `workflow_dispatch` both operands are empty, so the script received `""` and
`set -euo pipefail` killed it at line 10 before a single test ran — the run was
red because of its trigger, not its code.

The fix cannot be a workflow edit: ADR 0015 §3 has `ci-ok-published` publish red
for any pull request whose head `ci.yml` blob differs from the default branch, on
purpose. So the resolution belongs in this script, reading the event payload CI
already exports as `$GITHUB_EVENT_PATH`, and an empty *argument* stays an error
while an empty *base* is now resolvable.
"""

from __future__ import annotations

import json
import os
import shutil
import subprocess
import tempfile
import unittest

SOURCE = os.path.dirname(os.path.abspath(__file__))

PASSING_TEST = (
    "import unittest\n\n"
    "class SampleTests(unittest.TestCase):\n"
    "    def test_sample(self):\n"
    "        self.assertTrue(True)\n"
)


def git(repo: str, *args: str) -> str:
    done = subprocess.run(
        ["git", "-C", repo, *args], capture_output=True, text=True, check=True
    )
    return done.stdout.strip()


class BaseResolutionTest(unittest.TestCase):
    def setUp(self) -> None:
        self.repo = tempfile.mkdtemp()
        self.addCleanup(shutil.rmtree, self.repo, True)
        scripts = os.path.join(self.repo, ".github", "scripts")
        os.makedirs(scripts, exist_ok=True)
        for name in ("gate-tests.sh", "test-integrity.sh"):
            shutil.copy(os.path.join(SOURCE, name), os.path.join(scripts, name))
        with open(os.path.join(scripts, "test_sample.py"), "w", encoding="utf-8") as fh:
            fh.write(PASSING_TEST)
        git(self.repo, "init", "-q", "-b", "main")
        git(self.repo, "config", "user.email", "t@example.invalid")
        git(self.repo, "config", "user.name", "test")
        git(self.repo, "add", "-A")
        git(self.repo, "commit", "-q", "-m", "base")
        self.base = git(self.repo, "rev-parse", "HEAD")
        # The workflow checks out with `fetch-depth: 0`, so `origin/main` is a ref
        # in the checkout without a network fetch.
        git(self.repo, "update-ref", "refs/remotes/origin/main", self.base)
        with open(os.path.join(self.repo, "head_marker.txt"), "w", encoding="utf-8") as fh:
            fh.write("head\n")
        git(self.repo, "add", "-A")
        git(self.repo, "commit", "-q", "-m", "head")

    def run_script(self, *args: str, event: dict | None = None) -> subprocess.CompletedProcess:
        event_path = os.path.join(self.repo, "event.json")
        with open(event_path, "w", encoding="utf-8") as fh:
            json.dump(event if event is not None else {}, fh)
        env = dict(os.environ)
        env.update(
            {
                "GITHUB_EVENT_PATH": event_path,
                "GITHUB_EVENT_NAME": "workflow_dispatch",
                "TMPDIR": tempfile.gettempdir(),
            }
        )
        return subprocess.run(
            ["bash", ".github/scripts/gate-tests.sh", *args],
            cwd=self.repo,
            capture_output=True,
            text=True,
            env=env,
        )

    def test_an_empty_base_on_a_dispatch_resolves_the_merge_base(self) -> None:
        done = self.run_script("", event={"pull_request": None})
        self.assertEqual(0, done.returncode, done.stderr[-2000:])
        self.assertIn(f"gate-tests base: {self.base}", done.stdout)

    def test_an_empty_base_prefers_the_pull_request_payload(self) -> None:
        done = self.run_script(
            "", event={"pull_request": {"base": {"sha": self.base}}}
        )
        self.assertEqual(0, done.returncode, done.stderr[-2000:])
        self.assertIn(f"gate-tests base: {self.base}", done.stdout)

    def test_a_push_before_of_zeros_is_not_a_base(self) -> None:
        done = self.run_script("", event={"before": "0" * 40})
        self.assertEqual(0, done.returncode, done.stderr[-2000:])
        self.assertIn(f"gate-tests base: {self.base}", done.stdout)

    def test_no_argument_is_still_an_error(self) -> None:
        done = self.run_script(event={"pull_request": None})
        self.assertNotEqual(0, done.returncode)
        self.assertIn("base sha or ref required", done.stderr)

    def test_an_unresolvable_base_fails_closed(self) -> None:
        git(self.repo, "update-ref", "-d", "refs/remotes/origin/main")
        git(self.repo, "checkout", "-q", "--orphan", "orphan")
        git(self.repo, "commit", "-q", "-m", "orphan")
        done = self.run_script("", event={"pull_request": None})
        self.assertNotEqual(0, done.returncode)
        self.assertIn("::error title=ci::gate-tests could not resolve a base sha", done.stderr)


if __name__ == "__main__":
    unittest.main()
