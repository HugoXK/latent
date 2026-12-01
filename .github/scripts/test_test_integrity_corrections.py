"""The correction channel must stay narrow, auditable and fail-closed (#270).

`test-integrity.sh` fails a pull request that edits or deletes a base gate test,
which is what keeps a PR from weakening its own gate. A renderer-corrected
assertion is the one case where a base test legitimately changes, so the channel
added for `#270` is a registration file plus three conditions: the path is listed,
the ADR it names exists at the head, and that ADR cites the issue as `#<number>`.

These cases drive the guard against synthetic repositories. They are the negative
matrix the card requires: an unregistered edit fails, a registered edit whose ADR
is missing fails, one whose ADR does not cite the issue fails, and a deletion
fails even when registered — a correction may change an assertion, never remove a
test.
"""

from __future__ import annotations

import os
import subprocess
import tempfile
import unittest

SCRIPT = os.path.join(os.path.dirname(__file__), "test-integrity.sh")
TEST_FILE = os.path.join(".github", "scripts", "test_sample.py")
OTHER_TEST = os.path.join(".github", "scripts", "test_other.py")
ADR = os.path.join("docs", "decisions", "9999-sample-correction.md")
CORRECTIONS = os.path.join(".github", "agent", "test-corrections.txt")
ISSUE = "4242"

SAMPLE_TEST = (
    "import unittest\n\n"
    "class SampleTests(unittest.TestCase):\n"
    "    def test_a(self):\n"
    "        self.assertTrue(True)\n"
)
OTHER_SAMPLE = (
    "import unittest\n\n"
    "class OtherTests(unittest.TestCase):\n"
    "    def test_b(self):\n"
    "        self.assertTrue(True)\n"
)


def git(repo: str, *args: str) -> str:
    out = subprocess.run(
        ["git", "-C", repo, *args], capture_output=True, text=True, check=True
    )
    return out.stdout.strip()


def write(repo: str, relative: str, text: str) -> None:
    path = os.path.join(repo, relative)
    os.makedirs(os.path.dirname(path), exist_ok=True)
    with open(path, "w", encoding="utf-8") as handle:
        handle.write(text)


class CorrectionChannelTest(unittest.TestCase):
    def setUp(self) -> None:
        self.repo = tempfile.mkdtemp()
        git(self.repo, "init", "-q")
        git(self.repo, "config", "user.email", "t@example.invalid")
        git(self.repo, "config", "user.name", "test")
        write(self.repo, TEST_FILE, SAMPLE_TEST)
        write(self.repo, OTHER_TEST, OTHER_SAMPLE)
        git(self.repo, "add", "-A")
        git(self.repo, "commit", "-q", "-m", "base")
        self.base = git(self.repo, "rev-parse", "HEAD")

    def tearDown(self) -> None:
        subprocess.run(["rm", "-rf", self.repo], check=False)

    def weaken(self, relative: str = TEST_FILE) -> None:
        write(
            self.repo,
            relative,
            SAMPLE_TEST.replace("assertTrue(True)", "assertTrue(False)")
            + "# corrected\n",
        )

    def register(self, line: str) -> None:
        write(self.repo, CORRECTIONS, line + "\n")

    def run_guard(self) -> subprocess.CompletedProcess:
        return subprocess.run(
            ["bash", SCRIPT, self.base, ".github/scripts"],
            cwd=self.repo,
            capture_output=True,
            text=True,
        )

    # --- the one allowed shape --------------------------------------------

    def test_a_registered_correction_with_an_adr_that_cites_the_issue_passes(
        self,
    ) -> None:
        self.weaken()
        self.register(f"{TEST_FILE} {ADR} {ISSUE}")
        write(self.repo, ADR, f"# 9999 — sample\n\n- Issue: #{ISSUE}\n")
        result = self.run_guard()
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertIn("registered correction", result.stdout)
        self.assertIn("ok: gate tests are not weakened", result.stdout)

    # --- every other shape fails closed -----------------------------------

    def test_an_unregistered_edit_still_fails(self) -> None:
        self.weaken()
        result = self.run_guard()
        self.assertEqual(result.returncode, 1)
        self.assertIn("must not be weakened", result.stderr)

    def test_a_registered_edit_without_the_adr_fails(self) -> None:
        self.weaken()
        self.register(f"{TEST_FILE} {ADR} {ISSUE}")
        result = self.run_guard()
        self.assertEqual(result.returncode, 1)
        self.assertIn("must not be weakened", result.stderr)

    def test_a_registered_edit_whose_adr_does_not_cite_the_issue_fails(self) -> None:
        self.weaken()
        self.register(f"{TEST_FILE} {ADR} {ISSUE}")
        write(self.repo, ADR, "# 9999 — sample\n\n- Issue: none\n")
        result = self.run_guard()
        self.assertEqual(result.returncode, 1)
        self.assertIn("must not be weakened", result.stderr)

    def test_a_registration_without_an_issue_number_fails(self) -> None:
        self.weaken()
        self.register(f"{TEST_FILE} {ADR}")
        write(self.repo, ADR, f"# 9999 — sample\n\n- Issue: #{ISSUE}\n")
        result = self.run_guard()
        self.assertEqual(result.returncode, 1)

    def test_a_registration_for_another_path_does_not_cover_this_one(self) -> None:
        self.weaken()
        self.register(f"{OTHER_TEST} {ADR} {ISSUE}")
        write(self.repo, ADR, f"# 9999 — sample\n\n- Issue: #{ISSUE}\n")
        result = self.run_guard()
        self.assertEqual(result.returncode, 1)
        self.assertIn("must not be weakened", result.stderr)

    def test_a_registered_deletion_still_fails(self) -> None:
        # A correction changes an assertion; it never removes a test.
        os.remove(os.path.join(self.repo, TEST_FILE))
        self.register(f"{TEST_FILE} {ADR} {ISSUE}")
        write(self.repo, ADR, f"# 9999 — sample\n\n- Issue: #{ISSUE}\n")
        result = self.run_guard()
        self.assertEqual(result.returncode, 1)
        self.assertIn("is deleted at the head", result.stderr)

    def test_comment_lines_in_the_registration_are_ignored(self) -> None:
        self.weaken()
        write(
            self.repo,
            CORRECTIONS,
            "# a comment that names "
            + TEST_FILE
            + "\n\n"
            + f"{TEST_FILE} {ADR} {ISSUE}\n",
        )
        write(self.repo, ADR, f"# 9999 — sample\n\n- Issue: #{ISSUE}\n")
        result = self.run_guard()
        self.assertEqual(result.returncode, 0, result.stderr)

    def test_an_unchanged_tree_passes_without_a_registration(self) -> None:
        result = self.run_guard()
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertIn("ok: gate tests are not weakened", result.stdout)


if __name__ == "__main__":
    unittest.main()
