"""The T3 refusal must name who may write the approval line (#505).

`OWNER_APPROVAL_RE` checks the shape of the line, not the author of the
comment behind it; the sentence the gate prints is the only place a reader
learns that the signature is the owner's. This test pins both halves of that
sentence to the ADR that defines it.
"""

from pathlib import Path
import unittest

SOURCE = Path(__file__).with_name("pr_lint.py")
FRAGMENTS = ("written by the owner", "0070-review-gate-t3-seats")


class T3MessageTest(unittest.TestCase):
    def setUp(self) -> None:
        self.lines = [
            line
            for line in SOURCE.read_text(encoding="utf-8").splitlines()
            if "needs an owner approval line" in line
        ]

    def test_message_exists(self) -> None:
        self.assertEqual(len(self.lines), 1, "expected exactly one T3 refusal line")

    def test_message_names_the_owner_and_the_adr(self) -> None:
        line = self.lines[0]
        for fragment in FRAGMENTS:
            self.assertIn(fragment, line)


if __name__ == "__main__":
    unittest.main()
