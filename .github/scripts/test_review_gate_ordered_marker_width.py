"""Pin `list_content_column`'s marker width for ordered list items (#258).

`list_content_column()` computes an item's content column as
`indent + len(marker) + spaces`. Flattening `len(marker)` to `1` leaves every
existing gate test green, so the width needs its own fixtures.

The fixtures put the `Verdict:` line **inside** the fence (four spaces, within the
fence that opened at the item's content column + 3). GFM renders such a line as
code, so `None` is the CommonMark answer. A margin `Verdict:` twin would render as
a visible `<p>` — the fence ends with its containing block — so asserting `None` on
it would freeze a false red against the gate's own oracle (`review_gate.py:187-189`,
"GitHub renders as code must not score").

Measured at the tip and with `len(match.group("marker"))` flattened to `1`:

| opener line | tip | marker flattened to 1 |
| --- | --- | --- |
| `1. item` + 6-space `~~~` | `None` | `PASS` |
| `12. item` + 7-space `~~~` | `None` | `PASS` |

Both rows sit at the item's last admissible opener column (`content + 3`). Fixtures
at true `container + 4` (`1. item` + 7 spaces, `12. item` + 8 spaces) return `PASS`
under both models and would not catch the mutation, so they are not used.

This file is new on purpose: the existing `test_review_gate*.py` files are
base-guarded by `test-integrity.sh`.
"""

from __future__ import annotations

import unittest

import review_gate

HEAD = "a" * 40
PASS_LINE = f"Verdict: PASS at {HEAD}"


class OrderedMarkerWidthTests(unittest.TestCase):
    def test_a_single_digit_marker_six_space_opener_is_a_fence(self) -> None:
        body = f"1. item\n      ~~~\n    {PASS_LINE}\n"
        self.assertIsNone(review_gate.parse_verdict(body))

    def test_a_two_digit_marker_seven_space_opener_is_a_fence(self) -> None:
        body = f"12. item\n       ~~~\n    {PASS_LINE}\n"
        self.assertIsNone(review_gate.parse_verdict(body))


if __name__ == "__main__":
    unittest.main()
