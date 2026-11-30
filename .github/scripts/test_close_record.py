"""The delivery record must exist before a card reads as closed (#222).

GitHub closes a card itself when a merged PR body says `Fixes #n`, so the record
has to be written by an automation that runs after the merge. `evaluate(facts)`
is that entry point: it is pure, fixture-driven, and offline. It posts the four
lines only when a PASS verdict binds the merged head; otherwise it holds the card
with `record-pending`, because an automation that invents an approval is worse
than a card without a record.
"""

from __future__ import annotations

import unittest

import close_record

SHA = "a" * 40
OTHER = "b" * 40


def facts(**overrides: object) -> dict[str, object]:
    base: dict[str, object] = {
        "pr_number": 214,
        "pr_body": "feat(release): sign tags\n\nFixes #212\n",
        "merged": True,
        "merge_sha": SHA,
        "merger": "HugoXK",
        "required_reviewer": "HugoXK-bot",
        "verdict": {
            "state": "approved",
            "sha": SHA,
            "reviewer": "HugoXK-bot",
            "id": 7265904000,
        },
    }
    base.update(overrides)
    return base


class DeliveryRecordTests(unittest.TestCase):
    def test_a_merged_pr_with_a_pass_writes_the_four_lines(self) -> None:
        result = close_record.evaluate(facts())
        self.assertEqual(result["action"], "post", result["reason"])
        self.assertEqual(result["issues"], [212])
        record = result["record"]
        assert record is not None
        self.assertIn(f"Close: delivered {SHA}", record)
        self.assertIn("#214", record)
        self.assertIn(f"Evidence: #214 merged as {SHA}", record)
        self.assertIn("Decided-by: HugoXK", record)
        self.assertIn("Approved-by: HugoXK-bot", record)
        self.assertIn("7265904000", record)
        for line in ("Close:", "Evidence:", "Decided-by:", "Approved-by:"):
            self.assertIn(line, record)

    def test_a_merged_pr_without_a_pass_holds_and_writes_no_close(self) -> None:
        result = close_record.evaluate(facts(verdict=None))
        self.assertEqual(result["action"], "hold", result["reason"])
        self.assertIsNone(result["record"])
        self.assertEqual(result["issues"], [212])
        self.assertNotIn("Close:", str(result["record"]))

    def test_a_pass_at_another_head_does_not_bind(self) -> None:
        result = close_record.evaluate(
            facts(verdict={"state": "approved", "sha": OTHER, "reviewer": "HugoXK-bot", "id": 1})
        )
        self.assertEqual(result["action"], "hold", result["reason"])

    def test_a_pass_by_another_login_does_not_bind(self) -> None:
        result = close_record.evaluate(
            facts(verdict={"state": "approved", "sha": SHA, "reviewer": "HugoXK", "id": 1})
        )
        self.assertEqual(result["action"], "hold", result["reason"])

    def test_an_unmerged_pr_is_ignored(self) -> None:
        result = close_record.evaluate(facts(merged=False, merge_sha=None))
        self.assertEqual(result["action"], "ignore", result["reason"])

    def test_a_body_without_a_closing_keyword_is_ignored(self) -> None:
        result = close_record.evaluate(facts(pr_body="Refs #212 only\n"))
        self.assertEqual(result["action"], "ignore", result["reason"])
        self.assertEqual(result["issues"], [])

    def test_every_closing_keyword_and_issue_is_collected(self) -> None:
        body = "Fixes #212\nCloses #219\nresolved #77\n"
        self.assertEqual(close_record.closing_issues(body), [77, 212, 219])


if __name__ == "__main__":
    unittest.main()
