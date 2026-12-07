"""The T3 failure message names the signer (#505).

The rule is the delegated owner signature in
`docs/decisions/0070-review-gate-t3-seats.md`: the `- Owner approval:` line belongs
to the owner, not to the account that opened the pull request. `pr-lint` can only
check the shape of that line (`OWNER_APPROVAL_RE`), so the message is the one place
the boundary is stated; these tests pin the two fragments the message must carry and
the fact that it carries them on one line, so a reader of the failure output can
follow the citation.

This is a new test file, not an edit of `test_pr_lint.py`: `test-integrity.sh`
freezes the tests that exist on the base branch. The helper bodies are reused from
that module so the two files cannot drift in how they stub the API.
"""

from __future__ import annotations

import pathlib
import unittest

from test_pr_lint import ADR, ADR_FILE, body, run


class T3Message(unittest.TestCase):
    def test_the_failure_names_the_owner_and_cites_the_adr(self) -> None:
        code, out = run(body("T3", adr=ADR), files=[ADR_FILE])
        self.assertEqual(code, 1)
        self.assertIn("written by the owner", out)
        self.assertIn("0070-review-gate-t3-seats", out)

    def test_the_failure_says_a_bot_written_line_is_not_a_signature(self) -> None:
        code, out = run(body("T3", adr=ADR), files=[ADR_FILE])
        self.assertEqual(code, 1)
        self.assertIn("a bot-written line is not a signature", out)

    def test_the_old_sentence_survives_as_a_prefix(self) -> None:
        # The base test_pr_lint.py asserts this substring; the message must keep it
        # so the frozen assertion in that file stays true without an edit.
        code, out = run(body("T3", adr=ADR), files=[ADR_FILE])
        self.assertEqual(code, 1)
        self.assertIn("a T3 pull request needs an owner approval line", out)

    def test_the_two_fragments_are_on_one_source_line(self) -> None:
        # AC1 greps one line of pr_lint.py for both fragments; a split literal
        # would satisfy the runtime string and fail that check.
        source = pathlib.Path(__import__("pr_lint").__file__).read_text()
        lines = [ln for ln in source.splitlines() if "needs an owner approval line" in ln]
        self.assertEqual(len(lines), 1, lines)
        self.assertIn("written by the owner", lines[0])
        self.assertIn("0070-review-gate-t3-seats", lines[0])


if __name__ == "__main__":
    unittest.main()
