"""Pin the code-block rule against list-marker lookalikes in `parse_verdict()` (#248).

`#240` taught the parser to open a fence from its container's content column, so a
four-space `~~~` inside a list item is prose. It kept trusting `LIST_ITEM_RE` at any
indent, though, so a line inside an *indented code block* that merely starts with
`-` or `1.` raised the container, and the `Verdict:` under it reached
`VERDICT_LINE_RE`. GitHub renders that line as code, so the gate scored a verdict a
reader sees as quoted — the same fail-open class as `#140` and `#231`.

The rule is now symmetric with the fence opener: a marker opens an item only within
three columns of its container, because four is the container's code block. This
file is new on purpose — `test_review_gate_indented_opener.py` is on the base branch
now, and `test-integrity.sh` forbids editing a gate test that exists there.
"""

from __future__ import annotations

import unittest

import review_gate

HEAD = "a" * 40
PASS_LINE = f"Verdict: PASS at {HEAD}"


class CodeBlockLookalikeTests(unittest.TestCase):
    def test_a_code_block_line_looking_like_a_bullet_does_not_score(self) -> None:
        # The card's reproduction, one call: in GFM both lines are the code block.
        body = f"    - item\n      {PASS_LINE}\n"
        self.assertIsNone(review_gate.parse_verdict(body))

    def test_a_code_block_line_looking_like_an_ordered_item_does_not_score(
        self,
    ) -> None:
        body = f"    1. item\n       {PASS_LINE}\n"
        self.assertIsNone(review_gate.parse_verdict(body))

    def test_a_tab_indented_code_block_line_does_not_score(self) -> None:
        # A tab is a four-space indent, so this is the same code block after
        # `expandtabs(4)`; the tab-indented twin was named on the card.
        body = f"\t- item\n\t  {PASS_LINE}\n"
        self.assertIsNone(review_gate.parse_verdict(body))

    def test_a_lookalike_inside_a_real_item_is_still_code(self) -> None:
        # Inside `- item` (content column 2) a six-space marker is four past the
        # container, the item's own code block, so the eight-space verdict under
        # it continues that block rather than the item.
        body = f"- item\n\n      - not a list\n        {PASS_LINE}\n"
        self.assertIsNone(review_gate.parse_verdict(body))

    def test_a_real_list_item_still_tracks_its_content_column(self) -> None:
        # The guard against the cheap fix: dropping list tracking altogether would
        # pass the rows above and lose this one. A fence at the item's content
        # column closes at the margin, so the later verdict is prose and scores.
        body = f"- item\n  ~~~\n  code\n  ~~~\n\n{PASS_LINE}\n"
        self.assertEqual(review_gate.parse_verdict(body), "PASS")


if __name__ == "__main__":
    unittest.main()
