"""Pin the lazy-continuation/outdent half of the list-container model (#258).

Reading the card's measured input, `- item` followed by `x` (a paragraph line
outdented past the item's content column) pops the item, so the four-space `~~~`
below it is an ordinary indented code block at the margin and the margin
`Verdict:` line scores — the accepting direction. GFM reaches the same `PASS` by
the other route: `x` stays a lazy continuation, the fence opens inside the item,
and the margin line ends the item and its fence, so the verdict is visible prose.
The answer agrees; the model differs, which is why this needs its own pin.

The `x` line is what makes the test bite: deleting the
`while list_columns and indent < list_columns[-1]: list_columns.pop()` loop at
`review_gate.py:145-146` leaves the item open, the four-space line opens a fence
that a margin `Verdict:` cannot close, and this file's first case turns `None`.
The control (verdict inside the item's fence) is `None` with and without the loop,
so it is not produced by the pop.

This file is new on purpose: the existing `test_review_gate*.py` files are
base-guarded by `test-integrity.sh`, and a base test must not be edited here.
"""

from __future__ import annotations

import unittest

import review_gate

HEAD = "a" * 40
PASS_LINE = f"Verdict: PASS at {HEAD}"


class LazyContinuationOutdentTests(unittest.TestCase):
    def test_a_lazy_continuation_pops_the_item_and_the_margin_verdict_scores(self) -> None:
        body = f"- item\nx\n    ~~~\n    code\n{PASS_LINE}\n"
        self.assertEqual(review_gate.parse_verdict(body), "PASS")

    def test_a_verdict_inside_the_item_fence_still_does_not_score(self) -> None:
        # GFM renders this line as code, so `None` is the CommonMark answer; it
        # stays `None` with the pop loop deleted, so it is a control, not the pin.
        body = f"- item\n    ~~~\n    code\n    {PASS_LINE}\n"
        self.assertIsNone(review_gate.parse_verdict(body))


if __name__ == "__main__":
    unittest.main()
