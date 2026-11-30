"""Pin the list-container stack that `parse_verdict()` gets its column from (#247).

The stack of open list-item content columns shipped in #245 (ADR 0028), and no
test failed when it was replaced by `container = 0`. The four list fixtures in
`test_review_gate_indented_opener.py` survive that mutation: an opener four or
more columns past a *zero* container is caught by the close rule or by the
code-line skip, so both models return `None` for the same input.

The fixtures here are inputs where the two models disagree, so each one below
fails when the stack is removed:

  - opener inside a list item at `container + 1` / `container + 3` (four and five
    columns under a `- ` item). Under the stack the opener is a fence and the
    verdict under it is quoted (`None`); with `container = 0` the opener is one
    column too deep, no fence opens, and the verdict scores (`PASS`).
  - an opener one column past `container + 3`, which stays code under both models,
    followed by a verdict at `container + 2`. That line is prose inside the item,
    so it scores (`PASS`); with `container = 0` the same line is four columns deep
    and is skipped as indented code (`None`).

ADR 0028's consequence #4 decides the first three: fail closed, `None`. The close
rule is untouched, so a fence that opens deep inside an item still never closes.

This file is new on purpose: the `test_review_gate*.py` files on the base are
guarded by `test-integrity.sh` and must not be edited in a PR.
"""

from __future__ import annotations

import unittest

import review_gate

HEAD = "b" * 40
PASS_LINE = f"Verdict: PASS at {HEAD}"


class ContainerOpenerTests(unittest.TestCase):
    def test_a_list_item_tilde_fence_one_column_past_content_hides_the_verdict(
        self,
    ) -> None:
        # `- item` content column is 2, so four spaces is one column past it: a
        # fence, not an indented code block. The close rule is absolute (<= 3),
        # so this fence never closes and the verdict under it is quoted.
        body = f"- item\n    ~~~\n    code\n{PASS_LINE}\n"
        self.assertIsNone(review_gate.parse_verdict(body))

    def test_a_list_item_backtick_fence_one_column_past_content_hides_the_verdict(
        self,
    ) -> None:
        body = f"- item\n    ```\n    code\n{PASS_LINE}\n"
        self.assertIsNone(review_gate.parse_verdict(body))

    def test_a_list_item_fence_at_the_three_column_allowance_still_opens(self) -> None:
        # Five spaces is the last opener the item's content column admits
        # (container 2 + 3). A fourth space past the margin would be code.
        body = f"- item\n     ~~~\n     code\n{PASS_LINE}\n"
        self.assertIsNone(review_gate.parse_verdict(body))


class ContainerCodeThresholdTests(unittest.TestCase):
    def test_a_deep_opener_leaves_a_shallower_verdict_as_item_prose(self) -> None:
        # Six spaces is one past the item's allowance, so no fence opens. The
        # verdict at four spaces is then two columns past the item's content
        # column — a continuation paragraph, not indented code — and it scores.
        body = f"- item\n      ~~~\n    {PASS_LINE}\n"
        self.assertEqual(review_gate.parse_verdict(body), "PASS")


if __name__ == "__main__":
    unittest.main()
