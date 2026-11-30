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
        targets, unresolved = close_record.target_issues([212, 225, 226], lookup.get)
        self.assertEqual(targets, [212])
        self.assertEqual(unresolved, [])

    def test_an_unreadable_lookup_is_unresolved_not_a_silent_skip(self) -> None:
        # A 502 is not "not a closed issue": it is an unknown, and an unknown
        # target has to be held, never dropped (#225 review B5).
        targets, unresolved = close_record.target_issues(
            [212, 5001], lambda number: None if number == 5001 else {"state": "closed"}
        )
        self.assertEqual(targets, [212])
        self.assertEqual(unresolved, [5001])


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

    def test_a_comment_inside_a_fence_does_not_hide_a_later_closer(self) -> None:
        # Fenced content is literal, so a `<!--` in a code block opens no comment.
        # The whole-body strip made it hide every closer after the fence instead.
        body = "```html\n<!-- placeholder\n```\nFixes #212\n"
        self.assertEqual(close_record.closing_issues(body), [212])

    def test_a_closed_comment_inside_a_fence_stays_literal(self) -> None:
        body = "```html\n<!-- placeholder\n-->\n```\nFixes #212\n"
        self.assertEqual(close_record.closing_issues(body), [212])

    def test_a_closed_comment_outside_a_fence_hides_only_itself(self) -> None:
        body = "<!--\nFixes #123\n-->\nFixes #212\n"
        self.assertEqual(close_record.closing_issues(body), [212])

    def test_a_fence_marker_inside_an_html_comment_is_comment_text(self) -> None:
        # GitHub renders these markers as comment text, so they open no fence and
        # the real closer after `-->` still counts. Reading the fence branch first
        # left the fence open for the rest of the body (#225 review B6).
        self.assertEqual(
            close_record.closing_issues("<!--\n```\n-->\nFixes #215\n"), [215]
        )
        self.assertEqual(
            close_record.closing_issues("<!--\n~~~\n-->\nFixes #215\n"), [215]
        )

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

class BodyScanTests(unittest.TestCase):
    """The scan must read what GitHub reads: neither more nor less (#225 review B1).

    Markdown renders a `~~~` fence and a backtick fence the same way, so a scanner
    that only knows backticks reads the *example* inside a fenced demo as a real
    closer and invents a delivery record. A four-space indent is a code block for
    the same reason. The other direction matters too: a closing keyword behind a
    list marker or bold emphasis is a real closer, and missing it leaves a closed
    card without a record.
    """

    def test_a_tilde_fence_is_not_read_as_a_closer(self) -> None:
        body = "feat: x\n\ndemo:\n~~~\nFixes #5002\n~~~\n"
        self.assertEqual(close_record.closing_issues(body), [])

    def test_a_language_tagged_tilde_fence_is_not_read_as_a_closer(self) -> None:
        body = "feat: x\n\n~~~md\nFixes #5002\n~~~\n"
        self.assertEqual(close_record.closing_issues(body), [])

    def test_an_unclosed_tilde_fence_hides_the_rest(self) -> None:
        self.assertEqual(close_record.closing_issues("~~~\nFixes #5002\n"), [])

    def test_a_backtick_run_inside_a_tilde_fence_does_not_close_it(self) -> None:
        body = "feat: x\n\n~~~\n```\nFixes #5002\n```\n~~~\n"
        self.assertEqual(close_record.closing_issues(body), [])

    def test_an_indented_code_block_is_not_read_as_a_closer(self) -> None:
        body = "feat: x\n\ndemo:\n\n    Fixes #5003\n"
        self.assertEqual(close_record.closing_issues(body), [])

    def test_a_list_item_is_read_as_a_closer(self) -> None:
        self.assertEqual(close_record.closing_issues("- Fixes #5004\n"), [5004])
        self.assertEqual(close_record.closing_issues("  - Fixes #5007\n"), [5007])

    def test_a_numbered_list_item_is_read_as_a_closer(self) -> None:
        self.assertEqual(close_record.closing_issues("1. Fixes #5006\n"), [5006])

    def test_a_bold_closing_line_is_read_as_a_closer(self) -> None:
        self.assertEqual(close_record.closing_issues("**Fixes #5005**\n"), [5005])

    def test_a_fence_inside_a_list_item_still_hides_its_body(self) -> None:
        body = "- demo:\n\n  ~~~\n  Fixes #5002\n  ~~~\n"
        self.assertEqual(close_record.closing_issues(body), [])

    def test_a_four_space_indented_close_does_not_lift_the_fence(self) -> None:
        # CommonMark: a closing run may be indented at most three spaces, so this
        # line is content and the keyword under it is still fixed-width code. The
        # #231 indent hole, same class, in this scanner (#225 review).
        self.assertEqual(
            close_record.closing_issues("~~~\nfenced\n    ~~~\nFixes #212\n"), []
        )
        self.assertEqual(
            close_record.closing_issues("```\nfenced\n    ```\nFixes #212\n"), []
        )

    def test_a_tab_indented_close_does_not_lift_the_fence(self) -> None:
        # A tab counts as four spaces there, so it is content too.
        self.assertEqual(
            close_record.closing_issues("~~~\nfenced\n\t~~~\nFixes #212\n"), []
        )

    def test_a_three_space_indented_close_still_lifts_the_fence(self) -> None:
        # The control: three spaces are legal, so this close is real.
        self.assertEqual(
            close_record.closing_issues("~~~\nfenced\n   ~~~\nFixes #212\n"), [212]
        )


class MainSeamTests(unittest.TestCase):
    """`main()` is the production path: the writes it makes are the record (#225).

    The seam is driven with a stub API, so the tests stay offline, and the closing
    references GitHub reports are stubbed separately: when the scan and GitHub
    disagree the card must be labelled and the step must fail, because a closed
    card with no record and a green job is the defect #222 exists to prevent.
    """

    def _drive(
        self,
        body: str,
        closed_by_github: list[int] | None,
        card_comments: list[dict[str, object]] | None = None,
        lookup_fail: set[int] | None = None,
        graphql_error: bool = False,
    ) -> tuple[int, list[tuple[str, str, object]], bool]:
        import json
        import os
        import re
        import tempfile

        event = {
            "pull_request": {
                "number": 214,
                "merged": True,
                "merge_commit_sha": MERGE,
                "head": {"sha": HEAD},
                "body": body,
                "merged_by": {"login": "HugoXK"},
            }
        }
        handle = tempfile.NamedTemporaryFile("w", suffix=".json", delete=False)
        json.dump(event, handle)
        handle.close()
        calls: list[tuple[str, str, object]] = []
        comments = card_comments or []
        unreadable = lookup_fail or set()

        def fake_api(path: str, method: str = "GET", data: object = None) -> object:
            calls.append((method, path, data))
            if method != "GET":
                return {}
            if "/reviews" in path:
                return []
            if path.startswith("/issues/214/comments"):
                return [{"id": 9, "user": {"login": "HugoXK-bot"}, "body": f"Verdict: PASS at {HEAD}\n"}]
            if "/comments" in path:
                return comments
            card = re.fullmatch(r"/issues/(\d+)", path)
            if card and int(card.group(1)) in unreadable:
                raise RuntimeError(f"GitHub API 502 {path}: Bad Gateway")
            return {"number": 212, "state": "closed"}

        def fake_graphql(query: str, variables: dict[str, object]) -> object:
            raise RuntimeError("GitHub API 502 /graphql: Bad Gateway")

        originals = (
            close_record.api,
            close_record.github_closing_issues,
            close_record.graphql,
            close_record.REPO,
            close_record.required_reviewer,
            os.environ.get("GITHUB_EVENT_PATH"),
        )
        close_record.api = fake_api  # type: ignore[assignment]
        if graphql_error:
            close_record.graphql = fake_graphql  # type: ignore[assignment]
        else:
            close_record.github_closing_issues = lambda pr: closed_by_github  # type: ignore[assignment]
        close_record.REPO = "HugoXK/latent"
        close_record.required_reviewer = lambda: "HugoXK-bot"  # type: ignore[assignment]
        os.environ["GITHUB_EVENT_PATH"] = handle.name
        failed = False
        try:
            try:
                close_record.main()
            except SystemExit as exit_signal:
                failed = exit_signal.code not in (0, None)
        finally:
            (
                close_record.api,
                close_record.github_closing_issues,
                close_record.graphql,
                close_record.REPO,
                close_record.required_reviewer,
                previous,
            ) = originals
            if previous is None:
                os.environ.pop("GITHUB_EVENT_PATH", None)
            else:
                os.environ["GITHUB_EVENT_PATH"] = previous
            os.unlink(handle.name)
        return len(comments), calls, failed

    def test_a_readable_close_posts_the_record_and_stays_green(self) -> None:
        _, calls, failed = self._drive("Fixes #212\n", [212])
        self.assertFalse(failed)
        bodies = [data for method, path, data in calls if method == "POST" and "/comments" in path]
        self.assertEqual(len(bodies), 1)
        assert isinstance(bodies[0], dict)
        self.assertIn(f"Close: delivered {MERGE}", str(bodies[0]["body"]))
        self.assertNotIn("record-pending", str(bodies[0]["body"]))

    def test_a_miss_the_scan_could_not_read_fails_and_labels_the_card(self) -> None:
        # GitHub reports #5009 closed; the scan reads nothing (table cell).
        _, calls, failed = self._drive("feat: x\n\n| Fixes #5009 |\n", [5009])
        self.assertTrue(failed)
        labels = [data for method, path, data in calls if method == "POST" and path.endswith("/labels")]
        self.assertIn({"labels": ["record-pending"]}, labels)
        self.assertEqual(
            [path for method, path, data in calls if method == "POST" and path.endswith("/comments")],
            [],
        )

    def test_an_existing_record_is_not_posted_twice(self) -> None:
        commented, calls, failed = self._drive(
            "Fixes #212\n",
            [212],
            card_comments=[{"body": f"Close: delivered {MERGE}\nEvidence: #214 merged as {MERGE}\n"}],
        )
        self.assertFalse(failed)
        self.assertEqual(commented, 1)
        self.assertEqual(
            [path for method, path, data in calls if method == "POST" and path.endswith("/comments")],
            [],
        )

    def test_an_unreadable_target_lookup_holds_the_card_and_fails(self) -> None:
        # The scan read #5001 and GitHub says it closed, but the issue lookup
        # answers 502. Nothing was written, so the card is held and the step fails;
        # comparing GitHub's set against the *scan* made this look recorded (#225
        # review B5).
        _, calls, failed = self._drive(
            "Fixes #5001\n", [5001], lookup_fail={5001}
        )
        self.assertTrue(failed)
        labels = [data for method, path, data in calls if method == "POST" and path.endswith("/labels")]
        self.assertIn({"labels": ["record-pending"]}, labels)
        self.assertEqual(
            [path for method, path, data in calls if method == "POST" and path.endswith("/comments")],
            [],
        )

    def test_an_unanswerable_closing_reference_read_fails_closed(self) -> None:
        # No fact to bound the scan against is not a licence to stay green, and it
        # is not a licence to write either: the cards the scan read are held and
        # the step fails (#225 review B5b).
        _, calls, failed = self._drive("Fixes #212\n", None, graphql_error=True)
        self.assertTrue(failed)
        labels = [data for method, path, data in calls if method == "POST" and path.endswith("/labels")]
        self.assertIn({"labels": ["record-pending"]}, labels)
        self.assertEqual(
            [path for method, path, data in calls if method == "POST" and path.endswith("/comments")],
            [],
        )

    def test_a_fence_opened_on_a_list_marker_line_fabricates_no_record(self) -> None:
        # GFM renders this as a code block, so GitHub closes nothing — but the line
        # scan reads `Fixes #212`. Bounding the targets by the pull request's own
        # closing references is what stops the record from being invented (#225
        # review S1).
        body = "- note\n- ```html\n  Fixes #212\n  ```\n"
        self.assertEqual(close_record.closing_issues(body), [212])  # the scan over-reads
        _, calls, failed = self._drive(body, [])
        self.assertFalse(failed)
        self.assertEqual(
            [path for method, path, data in calls if method == "POST" and path.endswith("/comments")],
            [],
        )


if __name__ == "__main__":
    unittest.main()
