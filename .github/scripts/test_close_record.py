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

HEAD = "a" * 40
MERGE = "c" * 40
OTHER = "b" * 40


def facts(**overrides: object) -> dict[str, object]:
    base: dict[str, object] = {
        "pr_number": 214,
        "pr_body": "feat(release): sign tags\n\nFixes #212\n",
        "merged": True,
        "head_sha": HEAD,
        "merge_sha": MERGE,
        "existing_record": False,
        "merger": "HugoXK",
        "required_reviewer": "HugoXK-bot",
        "verdict": {
            "state": "approved",
            "sha": HEAD,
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
        self.assertIn(f"Close: delivered {MERGE}", record)
        self.assertIn("#214", record)
        self.assertIn(f"Evidence: #214 merged as {MERGE}", record)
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

    def test_a_pass_at_the_head_posts_even_when_the_merge_sha_differs(self) -> None:
        # The production shape: PASS binds the head, the squash commit is the
        # delivery sha. This used to be the hold case and made the writer dead.
        result = close_record.evaluate(facts())
        self.assertEqual(result["action"], "post", result["reason"])
        self.assertIn(f"delivered {MERGE}", result["record"])

    def test_an_existing_record_is_not_posted_twice(self) -> None:
        result = close_record.evaluate(facts(existing_record=True))
        self.assertEqual(result["action"], "ignore", result["reason"])
        self.assertIsNone(result["record"])

    def test_a_pass_by_another_login_does_not_bind(self) -> None:
        result = close_record.evaluate(
            facts(verdict={"state": "approved", "sha": HEAD, "reviewer": "HugoXK", "id": 1})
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

    def test_fenced_quoted_and_mid_sentence_references_do_not_close(self) -> None:
        self.assertEqual(close_record.closing_issues("```\nFixes #999\n```\n"), [])
        self.assertEqual(close_record.closing_issues("> Fixes #888\n"), [])
        self.assertEqual(close_record.closing_issues("This does not fix #777\n"), [])

    def test_only_closed_issues_are_targets(self) -> None:
        lookup = {
            212: {"number": 212, "state": "closed"},
            225: {"number": 225, "state": "closed", "pull_request": {"url": "x"}},
            226: {"number": 226, "state": "open"},
        }
        self.assertEqual(
            close_record.target_issues([212, 225, 226], lookup.get), [212]
        )


class CommentScanningTests(unittest.TestCase):
    """The close scan must read what GitHub reads, not more (#225 review).

    An HTML comment is not rendered, so a closing keyword inside one closes
    nothing; and a verdict is a *line* a reviewer wrote, not the string
    `Verdict: PASS at <sha>` appearing anywhere in their comment. A review that
    says "post `Verdict: PASS at <sha>` only when green" is a sentence about
    verdicts, not an approval.
    """

    def test_a_closing_keyword_inside_an_html_comment_closes_nothing(self) -> None:
        body = "docs: tidy the release page\n\n<!--\nFixes #123\n-->\n"
        self.assertEqual(close_record.closing_issues(body), [])
        # ... and therefore nothing is delivered for it.
        result = close_record.evaluate(facts(pr_body=body, targets=None))
        self.assertEqual(result["action"], "ignore", result["reason"])
        self.assertEqual(result["issues"], [])

    def test_an_unterminated_html_comment_hides_the_rest(self) -> None:
        body = "Fixes #212\n<!-- discussion follows\nFixes #123\n"
        self.assertEqual(close_record.closing_issues(body), [212])

    def _find_verdict(self, comments: list[dict[str, object]]) -> dict[str, object] | None:
        """`find_verdict` with the API replaced by fixtures: no network."""
        original = close_record.api

        def fake_api(path: str, method: str = "GET", data: object = None) -> object:
            return comments if "comments" in path else []

        close_record.api = fake_api  # type: ignore[assignment]
        try:
            return close_record.find_verdict(214, HEAD, "HugoXK-bot")
        finally:
            close_record.api = original  # type: ignore[assignment]

    def test_find_verdict_ignores_a_comment_that_only_mentions_the_marker(self) -> None:
        comments = [
            {
                "id": 1,
                "user": {"login": "HugoXK-bot"},
                "body": f"Post `Verdict: PASS at {HEAD}` only when CI is green.",
            }
        ]
        self.assertIsNone(self._find_verdict(comments))

    def test_find_verdict_ignores_a_blockquoted_verdict(self) -> None:
        comments = [
            {
                "id": 2,
                "user": {"login": "HugoXK-bot"},
                "body": f"> Verdict: PASS at {HEAD}\n\nwithdrawn, see below.",
            }
        ]
        self.assertIsNone(self._find_verdict(comments))

    def test_find_verdict_accepts_a_verdict_line_at_the_head(self) -> None:
        comments = [
            {
                "id": 3,
                "user": {"login": "HugoXK-bot"},
                "body": f"Reviewed the tip.\n\nVerdict: PASS at {HEAD}\n",
            }
        ]
        result = self._find_verdict(comments)
        self.assertIsNotNone(result)
        assert result is not None
        self.assertEqual(result["id"], 3)
        self.assertEqual(result["sha"], HEAD)

    def test_find_verdict_ignores_a_verdict_from_another_login(self) -> None:
        comments = [
            {"id": 4, "user": {"login": "HugoXK"}, "body": f"Verdict: PASS at {HEAD}\n"}
        ]
        self.assertIsNone(self._find_verdict(comments))




if __name__ == "__main__":
    unittest.main()
