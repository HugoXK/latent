"""Pin the indented-fence *opener* rule of `parse_verdict()` (#240).

`#231` bounded the closing run — a close line may be indented at most three
spaces — but the opener still took any `FENCE_RE` match on the stripped line. So
a top-level four-space `~~~` line opened a fence that no legal line could close,
and a legitimate verdict after it read as `None`. In GFM that line is an indented
code block, not a fence, which is why the two indents mean different things.

The fix decides *whether a fence opened* from the container's content column: at
top level a fence may be indented at most three spaces and a fourth makes the
line code; inside a list item the same three-space allowance is measured from the
item's content column, so `- item` followed by four spaces is content, not code.

The three rows below are the card's measured table; the nested case is the one
the design note asks for, because "innermost open item" is the claim and a
single-level fixture cannot test it. This file is new on purpose: the three
existing `test_review_gate*.py` files are base-guarded by `test-integrity.sh`.
"""

from __future__ import annotations

import unittest

import review_gate

HEAD = "a" * 40
PASS_LINE = f"Verdict: PASS at {HEAD}"


class IndentedOpenerTests(unittest.TestCase):
    def test_a_top_level_four_space_fence_is_a_code_block_not_a_fence(self) -> None:
        body = f"    ~~~\ncode\n    ~~~\n\n{PASS_LINE}\n"
        self.assertEqual(review_gate.parse_verdict(body), "PASS")

    def test_a_top_level_four_space_backtick_fence_is_a_code_block(self) -> None:
        body = f"    ```\ncode\n    ```\n\n{PASS_LINE}\n"
        self.assertEqual(review_gate.parse_verdict(body), "PASS")

    def test_a_top_level_three_space_fence_still_opens_and_closes(self) -> None:
        body = f"   ~~~\n{PASS_LINE}\n   ~~~\n\n{PASS_LINE}\n"
        self.assertEqual(review_gate.parse_verdict(body), "PASS")

    def test_an_indented_code_block_still_hides_the_verdict_inside_it(self) -> None:
        body = f"Quoted under a list item:\n\n    ~~~\n    {PASS_LINE}\n    ~~~\n"
        self.assertIsNone(review_gate.parse_verdict(body))


class ListContextTests(unittest.TestCase):
    def test_a_list_item_fence_at_its_content_column_opens_and_closes(self) -> None:
        body = f"- item\n  ~~~\n  code\n  ~~~\n\n{PASS_LINE}\n"
        self.assertEqual(review_gate.parse_verdict(body), "PASS")

    def test_a_list_item_fence_four_spaces_in_still_hides_the_verdict(self) -> None:
        # The fail-open control: accepting the opener as prose would score this
        # PASS, which is the #231 regression. It must stay a fence, so `None`.
        body = f"- item\n    ~~~\n    {PASS_LINE}\n    ~~~\n"
        self.assertIsNone(review_gate.parse_verdict(body))

    def test_the_innermost_list_item_sets_the_content_column(self) -> None:
        # Inner item starts at column 4, so a six-space opener is two spaces into
        # its content: a fence. Measured from the outer item (column 2) the same
        # line would be code and the four-space verdict below it would score.
        body = f"- outer\n  - inner\n      ~~~\n    {PASS_LINE}\n"
        self.assertIsNone(review_gate.parse_verdict(body))

    def test_a_fence_at_the_document_margin_still_opens(self) -> None:
        body = f"- item\n\n~~~\n{PASS_LINE}\n~~~\n"
        self.assertIsNone(review_gate.parse_verdict(body))


if __name__ == "__main__":
    unittest.main()
