"""A line that starts an HTML block hides that line, closer included (#234).

CommonMark's HTML block type 2 opens with `<!--` (at most three spaces in) and
runs to the line that contains `-->`; nothing on those lines is Markdown prose.
GitHub therefore never reads a closing keyword written after a same-line `-->`,
but a scanner that strips the comment first does: `<!-- x --> Fixes #7` came back
as `[7]`, and `hold_unverified()` then labelled a card that GitHub never closed.
The comment state is still entered for an *unclosed* `<!--`, and a closer on the
line after a closed comment still counts.
"""

from __future__ import annotations

import unittest

import close_record


class HtmlBlockCloserTest(unittest.TestCase):
    """The ten bodies of #234's acceptance table, one test per row group."""

    def test_a_same_line_closer_after_a_comment_is_not_a_closer(self) -> None:
        self.assertEqual(close_record.closing_issues("<!-- x --> Fixes #7\n"), [])

    def test_two_spaces_of_indent_still_open_the_html_block(self) -> None:
        self.assertEqual(close_record.closing_issues("  <!-- x --> Fixes #7\n"), [])

    def test_a_closed_inline_comment_hides_only_its_own_line(self) -> None:
        self.assertEqual(close_record.closing_issues("<!-- x -->\nFixes #7\n"), [7])

    def test_an_unterminated_comment_still_hides_the_rest(self) -> None:
        self.assertEqual(close_record.closing_issues("<!-- x\nFixes #7\n"), [])

    def test_a_closer_before_the_terminator_loses_to_the_comment(self) -> None:
        self.assertEqual(
            close_record.closing_issues("<!--\nFixes #7\n-->\nFixes #212\n"), [212]
        )

    def test_a_comment_after_the_closer_does_not_hide_it(self) -> None:
        self.assertEqual(close_record.closing_issues("Fixes #7 <!-- x -->\n"), [7])

    def test_a_comment_inside_a_fence_is_still_literal(self) -> None:
        self.assertEqual(
            close_record.closing_issues("```html\n<!-- x -->\n```\nFixes #7\n"), [7]
        )

    def test_four_spaces_is_an_indented_code_block_not_an_html_block(self) -> None:
        self.assertEqual(close_record.closing_issues("    <!-- x --> Fixes #7\n"), [])

    def test_a_short_comment_marker_closes_on_its_own_line(self) -> None:
        # `<!-->` and `<!--->` already contain `-->` on the opening line (#241).
        self.assertEqual(close_record.closing_issues("<!-->\nFixes #212\n"), [212])
        self.assertEqual(close_record.closing_issues("<!--->\nFixes #212\n"), [212])


if __name__ == "__main__":
    unittest.main()
