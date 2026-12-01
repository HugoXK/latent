"""A list item's end also ends the fence opened inside it (#270).

`visible_lines()` already ends a list item when a non-blank line is outdented past
the item's content column, but that maintenance sits *after* the fence branch, and
the fence branch ends in `continue`. So once a fence is open the item never ends,
the fence never ends with it, and a closing keyword written at the margin after an
unclosed list-item fence is swallowed as code.

GitHub's GFM does the opposite: the fenced block is part of the item, so the line
that ends the item ends the fence too, and that line is prose. These bodies are the
two shapes named in the card, plus the control the fix must not break (a body that
really is inside the fence) and a fence at the document margin, where no item exists
to end.
"""

from __future__ import annotations

import unittest

import close_record


class ContainerEndsFenceTest(unittest.TestCase):
    def test_a_margin_line_after_an_unclosed_item_fence_is_prose(self) -> None:
        # `- outer` puts the content column at two; the fence opens two past it.
        # `Fixes #5002` is at the margin, so it ends the item and the fence.
        body = "- outer\n\n    ```\nFixes #5002\n```\n"
        self.assertEqual(close_record.closing_issues(body), [5002])

    def test_the_visible_lines_keep_the_closing_keyword(self) -> None:
        body = "- outer\n\n    ```\nFixes #5002\n```\n"
        self.assertIn("Fixes #5002", list(close_record.visible_lines(body)))

    def test_an_inner_item_end_ends_the_fence_it_opened(self) -> None:
        # The inner item's content column is four, the fence six. The body line at
        # two is outdented past the inner item, so it ends the inner item and its
        # fence, while the outer item (column two) is still open.
        body = "- outer\n  - inner\n\n      ~~~\n  Fixes #5002\n      ~~~\n"
        self.assertEqual(close_record.closing_issues(body), [5002])

    def test_a_body_line_inside_the_fence_stays_code(self) -> None:
        # Control: the body sits at the content column, so it does not end the
        # item and the fence keeps it. Making the outdent test too eager would
        # read this `Fixes #5002` as prose and invent a close.
        body = "- demo:\n\n    ```\n  Fixes #5002\n    ```\n"
        self.assertEqual(close_record.closing_issues(body), [])

    def test_an_unclosed_fence_at_the_margin_hides_to_the_end(self) -> None:
        # Control: there is no item, so no outdent can end the fence; the keyword
        # stays code even though it looks like a list item.
        body = "```\n- Fixes #5002\n```\n"
        self.assertEqual(close_record.closing_issues(body), [])

    def test_the_item_end_is_read_once_not_twice(self) -> None:
        # The prose line that ends the item must not be re-emitted as fence body
        # or dropped: exactly one close comes out of this body.
        body = "- outer\n\n    ```\nFixes #5002\n\nFixes #5003\n"
        self.assertEqual(close_record.closing_issues(body), [5002, 5003])


if __name__ == "__main__":
    unittest.main()
