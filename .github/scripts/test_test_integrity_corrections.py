"""The correction channel must stay narrow, auditable and fail-closed (#270).

`test-integrity.sh` fails a pull request that edits or deletes a base gate test,
which is what keeps a PR from weakening its own gate. A renderer-corrected
assertion is the one case where a base test legitimately changes, so the channel
added for `#270` is a registration file plus five conditions: the named record is
an ADR under `docs/decisions/` that exists at the head and cites the issue as
`#<number>`; that ADR names the corrected file; the file is not a test of the guard
itself; the head keeps at least the base's `def test_` and `assert` counts; and the
file is not deleted.

The conditions are mechanical because the registration is written by the pull
request it authorises — there is no independent approver — so every remaining
weakness must at least be declared, cited, file-specific and shape-preserving.
A registration that points at a changelog fragment (which carries the issue number
but is not a decision) is the probe this file was extended for: it used to pass.

These cases drive the guard against synthetic repositories. The negative matrix is:
an unregistered edit fails; an ADR that is missing, outside `docs/decisions/`, does
not cite the issue, does not name the file, or names another file fails; a
registration without an issue number fails; the guard's own tests can never be
corrected; a correction that removes a method or empties an assertion fails; and a
deletion fails even when registered. The positive cases show the normal path still
works and that `--registered-paths` returns exactly the validated set.

`gate-tests.sh` asks for that set through the explicit mode instead of parsing the
verdict text, so rewording a message cannot quietly send a corrected test back to
its base copy.
"""

from __future__ import annotations

import os
import subprocess
import tempfile
import unittest

SCRIPT = os.path.join(os.path.dirname(__file__), "test-integrity.sh")
TEST_FILE = os.path.join(".github", "scripts", "test_sample.py")
OTHER_TEST = os.path.join(".github", "scripts", "test_other.py")
GUARD_TESTS = (
    os.path.join(".github", "scripts", "test_gate_test_integrity.py"),
    os.path.join(".github", "scripts", "test_test_integrity_corrections.py"),
    os.path.join(".github", "scripts", "test_integrity_guard.py"),
)
ADR = os.path.join("docs", "decisions", "9999-sample-correction.md")
NOTES = os.path.join("notes", "9999-not-a-decision.md")
CHANGELOG = os.path.join("changelog.d", "4242-sample.md")
CORRECTIONS = os.path.join(".github", "agent", "test-corrections.txt")
ISSUE = "4242"

SAMPLE_TEST = (
    "import unittest\n\n"
    "class SampleTests(unittest.TestCase):\n"
    "    def test_a(self):\n"
    "        self.assertTrue(True)\n"
    "    def test_b(self):\n"
    "        self.assertTrue(True)\n"
)
OTHER_SAMPLE = (
    "import unittest\n\n"
    "class OtherTests(unittest.TestCase):\n"
    "    def test_b(self):\n"
    "        self.assertTrue(True)\n"
)
# A correction swaps a pinned value; this one also adds an assertion, which is the
# allowed direction (the head may grow, never shrink).
CORRECTED_ADDING_AN_ASSERT = (
    "import unittest\n\n"
    "class SampleTests(unittest.TestCase):\n"
    "    def test_a(self):\n"
    "        self.assertTrue(False)\n"
    "        self.assertIn(5002, (5002,))\n"
    "    def test_b(self):\n"
    "        self.assertTrue(True)\n"
)
# Same story, but one method is gone: the count check must catch it.
CORRECTED_REMOVING_A_METHOD = (
    "import unittest\n\n"
    "class SampleTests(unittest.TestCase):\n"
    "    def test_a(self):\n"
    "        self.assertTrue(False)\n"
)
# The method survives with its name, the assertion does not: still a weakening.
CORRECTED_EMPTYING_A_TEST = (
    "import unittest\n\n"
    "class SampleTests(unittest.TestCase):\n"
    "    def test_a(self):\n"
    "        self.assertTrue(False)\n"
    "    def test_b(self):\n"
    "        pass\n"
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


def adr_text(
    file_name: str | None = TEST_FILE, issue: str | None = ISSUE
) -> str:
    """An ADR body with the two fields the guard reads, each independently absent.

    A case omits one field so exactly one condition can fail; a case that omitted
    both would still be red but would not say which check it pins.
    """
    lines = ["# 9999 — sample correction"]
    if issue is not None:
        lines.append(f"- Issue: #{issue}")
    if file_name is not None:
        lines.append(f"- File: {file_name}")
    return "\n".join(lines) + "\n"


class CorrectionChannelTest(unittest.TestCase):
    def setUp(self) -> None:
        self.repo = tempfile.mkdtemp()
        git(self.repo, "init", "-q")
        git(self.repo, "config", "user.email", "t@example.invalid")
        git(self.repo, "config", "user.name", "test")
        write(self.repo, TEST_FILE, SAMPLE_TEST)
        write(self.repo, OTHER_TEST, OTHER_SAMPLE)
        for guard_test in GUARD_TESTS:
            write(self.repo, guard_test, SAMPLE_TEST)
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

    def run_registered(self) -> subprocess.CompletedProcess:
        """Ask the machine interface, the one `gate-tests.sh` consumes."""
        return subprocess.run(
            ["bash", SCRIPT, "--registered-paths", self.base, ".github/scripts"],
            cwd=self.repo,
            capture_output=True,
            text=True,
        )

    # --- the allowed shape ------------------------------------------------

    def test_a_registered_correction_with_an_adr_that_cites_the_issue_passes(
        self,
    ) -> None:
        self.weaken()
        self.register(f"{TEST_FILE} {ADR} {ISSUE}")
        write(self.repo, ADR, adr_text())
        result = self.run_guard()
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertIn("registered correction", result.stdout)
        self.assertIn("ok: gate tests are not weakened", result.stdout)

    def test_a_correction_that_adds_an_assertion_still_passes(self) -> None:
        # The check is "the head may not shrink", not "the head must not change".
        write(self.repo, TEST_FILE, CORRECTED_ADDING_AN_ASSERT)
        self.register(f"{TEST_FILE} {ADR} {ISSUE}")
        write(self.repo, ADR, adr_text())
        result = self.run_guard()
        self.assertEqual(result.returncode, 0, result.stderr)

    def test_registered_paths_lists_exactly_the_validated_registration(self) -> None:
        # `gate-tests.sh` runs the head copy of the paths in this list, so the list
        # must be the same set the verdict accepts — not a re-derived guess.
        self.weaken()
        self.register(f"{TEST_FILE} {ADR} {ISSUE}")
        write(self.repo, ADR, adr_text())
        result = self.run_registered()
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(result.stdout.split(), [TEST_FILE])

    def test_registered_paths_is_empty_when_a_condition_does_not_hold(self) -> None:
        # No validated registration means no head copy: the base copy stays in
        # force, which is the fail-closed direction.
        self.weaken()
        self.register(f"{TEST_FILE} {ADR} {ISSUE}")
        write(self.repo, ADR, adr_text(file_name=None))
        result = self.run_registered()
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(result.stdout.strip(), "")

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

    def test_a_registration_pointing_at_a_changelog_fails(self) -> None:
        # The probe this file was extended for: a changelog fragment carries the
        # issue number and can name the file, but it is not a decision record.
        self.weaken()
        write(
            self.repo,
            CHANGELOG,
            f"Corrected test_sample.py for #{ISSUE}; details in the ADR.\n",
        )
        self.register(f"{TEST_FILE} {CHANGELOG} {ISSUE}")
        result = self.run_guard()
        self.assertEqual(result.returncode, 1)
        self.assertIn("must not be weakened", result.stderr)
        self.assertEqual(self.run_registered().stdout.strip(), "")

    def test_a_registration_whose_record_is_outside_docs_decisions_fails(self) -> None:
        self.weaken()
        self.register(f"{TEST_FILE} {NOTES} {ISSUE}")
        write(self.repo, NOTES, adr_text())
        result = self.run_guard()
        self.assertEqual(result.returncode, 1)
        self.assertIn("must not be weakened", result.stderr)

    def test_a_registered_edit_whose_adr_does_not_cite_the_issue_fails(self) -> None:
        self.weaken()
        self.register(f"{TEST_FILE} {ADR} {ISSUE}")
        write(self.repo, ADR, adr_text(issue=None))
        result = self.run_guard()
        self.assertEqual(result.returncode, 1)
        self.assertIn("must not be weakened", result.stderr)

    def test_a_registered_edit_whose_adr_does_not_name_the_file_fails(self) -> None:
        # A general ADR can cite the issue and still say nothing about the test it
        # authorises — a "decision record" with no decision about this file.
        self.weaken()
        self.register(f"{TEST_FILE} {ADR} {ISSUE}")
        write(self.repo, ADR, adr_text(file_name=None))
        result = self.run_guard()
        self.assertEqual(result.returncode, 1)
        self.assertIn("must not be weakened", result.stderr)

    def test_a_registered_edit_whose_adr_names_another_file_fails(self) -> None:
        # Naming some test is not naming this one; the guard checks the basename.
        self.weaken()
        self.register(f"{TEST_FILE} {ADR} {ISSUE}")
        write(self.repo, ADR, adr_text(file_name=OTHER_TEST))
        result = self.run_guard()
        self.assertEqual(result.returncode, 1)
        self.assertIn("must not be weakened", result.stderr)

    def test_the_guards_own_tests_can_never_be_corrected(self) -> None:
        # A correction there would let a PR switch off the recursion that is
        # checking it, so the deny-list rejects a registration that is otherwise
        # well formed — valid ADR, cited issue, named file.
        for guard_test in GUARD_TESTS:
            with self.subTest(guard_test=guard_test):
                self.weaken(guard_test)
                self.register(f"{guard_test} {ADR} {ISSUE}")
                write(self.repo, ADR, adr_text(file_name=guard_test))
                result = self.run_guard()
                self.assertEqual(result.returncode, 1)
                self.assertIn("must not be weakened", result.stderr)

    def test_a_correction_that_removes_a_test_method_fails(self) -> None:
        write(self.repo, TEST_FILE, CORRECTED_REMOVING_A_METHOD)
        self.register(f"{TEST_FILE} {ADR} {ISSUE}")
        write(self.repo, ADR, adr_text())
        result = self.run_guard()
        self.assertEqual(result.returncode, 1)
        self.assertIn("must not be weakened", result.stderr)

    def test_a_correction_that_empties_a_test_fails(self) -> None:
        write(self.repo, TEST_FILE, CORRECTED_EMPTYING_A_TEST)
        self.register(f"{TEST_FILE} {ADR} {ISSUE}")
        write(self.repo, ADR, adr_text())
        result = self.run_guard()
        self.assertEqual(result.returncode, 1)
        self.assertIn("must not be weakened", result.stderr)

    def test_a_registration_without_an_issue_number_fails(self) -> None:
        self.weaken()
        self.register(f"{TEST_FILE} {ADR}")
        write(self.repo, ADR, adr_text())
        result = self.run_guard()
        self.assertEqual(result.returncode, 1)

    def test_a_registration_for_another_path_does_not_cover_this_one(self) -> None:
        self.weaken()
        self.register(f"{OTHER_TEST} {ADR} {ISSUE}")
        write(self.repo, ADR, adr_text(file_name=OTHER_TEST))
        result = self.run_guard()
        self.assertEqual(result.returncode, 1)
        self.assertIn("must not be weakened", result.stderr)

    def test_a_registered_deletion_still_fails(self) -> None:
        # A correction changes an assertion; it never removes a test.
        os.remove(os.path.join(self.repo, TEST_FILE))
        self.register(f"{TEST_FILE} {ADR} {ISSUE}")
        write(self.repo, ADR, adr_text())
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
        write(self.repo, ADR, adr_text())
        result = self.run_guard()
        self.assertEqual(result.returncode, 0, result.stderr)

    def test_an_unchanged_tree_passes_without_a_registration(self) -> None:
        result = self.run_guard()
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertIn("ok: gate tests are not weakened", result.stdout)


if __name__ == "__main__":
    unittest.main()
