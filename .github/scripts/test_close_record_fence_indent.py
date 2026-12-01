"""A top-level fence opener is bounded by its container's content column (#242).

`#225` bounded only the closing run: a closing marker may be indented at most
three spaces, so `    ~~~` inside an open fence is content (#231's indent hole,
same class). The opener branch never looked at the indent, so a four-space or
tab-indented line at top level opened a fence that the close branch would never
accept: `    ```\\nFixes #212\\n` returned `[]`, and `hold_unreadable()` then held a
card GitHub had closed.

The bound is relative to the fence's container, not to the line start. A fence
inside a list item is indented to the item's content column, and may sit up to
three spaces past it; its body and its closing marker are then at least at the
content column, and a prose closer after the list still counts. Bounding the
opener to an absolute `indent <= 3` fixes the top-level cases and breaks this
one: `    ``` ` in a list item would stop opening, and a body line at the
content column would leak out as prose.
"""

from __future__ import annotations

import unittest

import close_record


class FenceOpenerIndentTest(unittest.TestCase):
    """`#242`'s four measured forms, then the control that bounds the fix."""

    def test_a_four_space_indented_backtick_opener_is_an_indented_code_block(
        self,
    ) -> None:
        self.assertEqual(close_record.closing_issues("    ```\nFixes #212\n"), [212])

    def test_a_tab_indented_backtick_opener_is_an_indented_code_block(self) -> None:
        self.assertEqual(close_record.closing_issues("\t```\nFixes #212\n"), [212])

    def test_a_four_space_indented_tilde_opener_is_an_indented_code_block(self) -> None:
        self.assertEqual(close_record.closing_issues("    ~~~\nFixes #212\n"), [212])

    def test_a_tab_indented_tilde_opener_is_an_indented_code_block(self) -> None:
        self.assertEqual(close_record.closing_issues("\t~~~\nFixes #212\n"), [212])

    def test_an_unindented_closer_after_those_openers_is_prose(self) -> None:
        # The same four forms with the closer the body promised, so the case that
        # reads `Fixes #212` is not mistaken for a fence body that never closes.
        for body in (
            "    ```\nFixes #212\n```\n",
            "\t```\nFixes #212\n```\n",
            "    ~~~\nFixes #212\n~~~\n",
            "\t~~~\nFixes #212\n~~~\n",
        ):
            with self.subTest(body=body):
                self.assertEqual(close_record.closing_issues(body), [212])

    def test_a_list_item_fence_past_the_content_column_still_hides_its_body(
        self,
    ) -> None:
        # Control for the bound: the item's content column is two, the fence opens
        # two spaces past it, and the body sits at the content column — inside the
        # fence, hidden. An absolute `indent <= 3` stops this fence from opening and
        # reads the body line as prose (#242's fix caution).
        body = "- demo:\n\n    ```\n  Fixes #5002\n    ```\n"
        self.assertEqual(close_record.closing_issues(body), [])

    def test_a_list_item_fence_at_the_content_column_closes_where_it_opened(
        self,
    ) -> None:
        # `1.  ` puts the content column at four, so both the opener and the closer
        # are four spaces in: legal for the item, and the closer must lift the fence
        # or the real prose closer after the list is swallowed.
        body = "1.  demo:\n\n    ~~~\n    body\n    ~~~\n\nFixes #212\n"
        self.assertEqual(close_record.closing_issues(body), [212])

    def test_a_nested_item_bounds_the_fence_by_its_own_column(self) -> None:
        # The inner item's content column is four, so the fence six spaces in sits
        # two past it and opens. Its body line at two is outdented past the inner
        # item, so GFM ends the inner item *and* the fence opened inside it, and
        # `Fixes #5002` renders as prose — the outer item (column two) is still
        # open, so the line is inside that item's text (#270; ADR 0029 Amendment).
        # This body used to assert `[]`, which pinned the parser's swallow, not
        # GFM; the corrected expectation is registered in
        # `.github/agent/test-corrections.txt`.
        body = "- outer\n  - inner\n\n      ~~~\n  Fixes #5002\n      ~~~\n"
        self.assertEqual(close_record.closing_issues(body), [5002])

    def test_a_list_that_ends_at_an_outdented_line_no_longer_bounds(self) -> None:
        # The item's column is two until a prose line at the margin ends it; after
        # that a four-space opener is an indented code block again, not a fence
        # that hides the closer.
        body = "- outer\nprose\n\n    ```\nFixes #212\n    ```\n"
        self.assertEqual(close_record.closing_issues(body), [212])

    def test_three_spaces_still_open_a_top_level_fence(self) -> None:
        # The control on the other side: three spaces are a legal fence indent, so
        # the body is hidden and the closer after it is read.
        self.assertEqual(
            close_record.closing_issues("   ```\nFixes #999\n   ```\nFixes #212\n"),
            [212],
        )


if __name__ == "__main__":
    unittest.main()
