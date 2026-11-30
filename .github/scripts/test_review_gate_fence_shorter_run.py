"""Pin the short-run close clause of `parse_verdict()` (#238).

A fence is closed only by a run of the *same* marker that is at least as long as
the opening run (CommonMark). `test_review_gate_fence_tilde.py` covers marker
mismatch, trailing text and indentation, but never a shorter run: delete
`and len(run) >= len(fence)` at `review_gate.py:130` and the old suites stay
green while a four-tilde block closed by three tildes lifts the fence and scores
the `Verdict: PASS` quoted under it — the fail-open shape of `#140`.

This file is new on purpose: the two existing fence tests are base-guarded by
`test-integrity.sh`, and the regression net belongs in its own file, as it did
for `#133`.
"""

from __future__ import annotations

import unittest

import review_gate

HEAD = "a" * 40
PASS_LINE = f"Verdict: PASS at {HEAD}"


class ShorterRunCloseTests(unittest.TestCase):
    def test_a_shorter_tilde_run_keeps_the_fence_open(self) -> None:
        # A four-tilde opener is closed by tildes, but three is a shorter run and
        # therefore content: the quoted PASS underneath stays quoted.
        body = f"~~~~\nquoted\n~~~\n{PASS_LINE}\n"
        self.assertIsNone(review_gate.parse_verdict(body))

    def test_a_shorter_backtick_run_keeps_the_fence_open(self) -> None:
        body = f"````\nquoted\n```\n{PASS_LINE}\n"
        self.assertIsNone(review_gate.parse_verdict(body))

    def test_an_equal_length_tilde_run_still_closes(self) -> None:
        # The control: the previous two cases must fail for the right reason, not
        # because fenced verdicts are ignored outright.
        body = f"~~~\nquoted\n~~~\n\n{PASS_LINE}\n"
        self.assertEqual(review_gate.parse_verdict(body), "PASS")

    def test_a_longer_tilde_run_still_closes(self) -> None:
        body = f"~~~\nquoted\n~~~~\n\n{PASS_LINE}\n"
        self.assertEqual(review_gate.parse_verdict(body), "PASS")


if __name__ == "__main__":
    unittest.main()
