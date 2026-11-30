"""Pin the tilde-fence behaviour of `parse_verdict()` (#140).

`parse_verdict()` treated only backticks as a fence, so a `~~~` block — valid
CommonMark, rendered as a fenced block by GitHub — was read as prose: a PASS
quoted inside one scored as if the reviewer had just written it. The failure
mode is the one this file buys: paste an old verdict inside `~~~` and the gate
moves on its own.

The shape mirrors `test_review_gate_fence.py` (seven cases, backticks), which is
a base-guarded test and stays byte-identical: the tilde cases go in this new
file, which `test-integrity.sh` allows.
"""

from __future__ import annotations

import unittest

import review_gate

HEAD = "a" * 40
PASS_LINE = f"Verdict: PASS at {HEAD}"


class TildeFencedVerdictTests(unittest.TestCase):
    def test_a_fenced_pass_is_ignored(self) -> None:
        body = f"Here is what I said before:\n\n~~~\n{PASS_LINE}\n~~~\n"
        self.assertIsNone(review_gate.parse_verdict(body))

    def test_a_fenced_pass_with_a_language_tag_is_ignored(self) -> None:
        body = f"Quote from the previous review:\n\n~~~text\n{PASS_LINE}\n~~~\n"
        self.assertIsNone(review_gate.parse_verdict(body))

    def test_an_indented_fence_is_ignored(self) -> None:
        body = f"Quoted under a list item:\n\n    ~~~\n    {PASS_LINE}\n    ~~~\n"
        self.assertIsNone(review_gate.parse_verdict(body))

    def test_an_unclosed_fence_hides_the_rest_of_the_body(self) -> None:
        body = f"A quote that was never closed:\n\n~~~\n{PASS_LINE}\n"
        self.assertIsNone(review_gate.parse_verdict(body))

    def test_a_blockquoted_pass_is_ignored(self) -> None:
        body = f"> {PASS_LINE}\n\nThat was the earlier verdict."
        self.assertIsNone(review_gate.parse_verdict(body))

    def test_a_blockquote_adjacent_tilde_fence_is_ignored(self) -> None:
        body = (
            "The review said:\n\n"
            f"> older text\n\n~~~\n{PASS_LINE}\n~~~\n"
        )
        self.assertIsNone(review_gate.parse_verdict(body))


class TildeFenceControlTests(unittest.TestCase):
    def test_a_plain_verdict_still_parses(self) -> None:
        self.assertEqual(review_gate.parse_verdict(PASS_LINE), "PASS")

    def test_a_fence_closes_and_a_later_verdict_still_parses(self) -> None:
        body = (
            "Earlier text, quoted:\n\n"
            f"~~~\n{PASS_LINE}\n~~~\n\n"
            "Now my own verdict, which is a request for changes:\n\n"
            f"Verdict: REQUEST_CHANGES at {HEAD}\n"
        )
        self.assertEqual(review_gate.parse_verdict(body), "REQUEST_CHANGES")

    def test_a_tilde_close_with_trailing_text_keeps_the_fence_open(self) -> None:
        # CommonMark: a closing fence line is the run plus optional spaces. The
        # line below is a paragraph inside the fence, so the PASS after it is
        # still quoted text and must score nothing.
        body = f"~~~\nfenced example\n~~~~ text\n{PASS_LINE}\n"
        self.assertIsNone(review_gate.parse_verdict(body))

    def test_a_backtick_close_with_trailing_text_keeps_the_fence_open(self) -> None:
        body = f"```\nfenced example\n```` text\n{PASS_LINE}\n"
        self.assertIsNone(review_gate.parse_verdict(body))

    def test_a_tilde_run_does_not_close_a_backtick_fence(self) -> None:
        # Fails closed: a mixed marker must not lift the fence and expose the
        # quoted PASS that follows it.
        body = f"```\nsome text\n~~~\n{PASS_LINE}\n```\n"
        self.assertIsNone(review_gate.parse_verdict(body))

    def test_a_four_space_indented_tilde_close_keeps_the_fence_open(self) -> None:
        # CommonMark lets a closing fence be indented at most three spaces. Four
        # spaces make the line content, so the fence stays open and the PASS under
        # it is still quoted text (#140 review, `#231`).
        body = f"~~~\nfenced example\n    ~~~\n{PASS_LINE}\n"
        self.assertIsNone(review_gate.parse_verdict(body))

    def test_a_four_space_indented_backtick_close_keeps_the_fence_open(self) -> None:
        body = f"```\nfenced example\n    ```\n{PASS_LINE}\n"
        self.assertIsNone(review_gate.parse_verdict(body))

    def test_a_tab_indented_close_keeps_the_fence_open(self) -> None:
        # A tab counts as a four-space indent for that rule, so the column has to
        # be measured after expandtabs; counting spaces only reads it as zero and
        # lifts the fence (#140 review, `#231`).
        body = f"~~~\nfenced example\n\t~~~\n{PASS_LINE}\n"
        self.assertIsNone(review_gate.parse_verdict(body))

    def test_a_three_space_indented_close_still_closes(self) -> None:
        # The control: three spaces are legal on a closing fence, so this one has
        # to close and expose the verdict below it.
        body = f"~~~\nfenced example\n   ~~~\n\n{PASS_LINE}\n"
        self.assertEqual(review_gate.parse_verdict(body), "PASS")


if __name__ == "__main__":
    unittest.main()
