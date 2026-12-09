"""#479: only a review object can block; a comment `REQUEST_CHANGES` is not a verdict.

The gate reads verdicts from four channels. A `CHANGES_REQUESTED` **review**
blocks until two records retire it (#278). A `Verdict: REQUEST_CHANGES` in a PR
issue comment or a commit comment was also counted, but it has no review object
and no id for the `Supersedes:`/`Dismiss:` grammar. So it behaved as a verdict
without a block: a later PASS retired it silently, and a later comment could
override a PASS even though no review said no.

This pins the second shape the card allows: the comment channels accept a PASS
and nothing else. The review channels are unchanged.

A new file, not an edit of `test_review_gate_supersede.py`, so the #278 cases
stay byte-for-byte the same.
"""

from __future__ import annotations

import unittest
from unittest.mock import patch

import review_gate
from test_review_gate_supersede import FakeApi as BaseFakeApi
from test_review_gate_supersede import HEAD, HUMAN, REVIEWER, WRITERS, pass_body, pull, review

COMMENT = "Verdict: REQUEST_CHANGES at " + HEAD
# The PASS channels run the same checkable-body rule as a review (#386).
PASS_COMMENT = pass_body()


def issue_comment(body: str, stamp: str = "2026-12-06T00:00:00Z") -> dict:
    return {
        "user": {"login": REVIEWER},
        "body": body,
        "created_at": stamp,
    }


class FakeApi(BaseFakeApi):
    def __init__(self, *args, commit_comments: list[dict] | None = None, **kwargs):
        super().__init__(*args, **kwargs)
        self.commit_comments = commit_comments or []

    def __call__(self, path: str, method: str = "GET", data=None):
        if "/commits/" in path and "/comments" in path:
            return self.commit_comments
        return super().__call__(path, method, data)


def verdict(fake: FakeApi) -> tuple[bool | None, str]:
    with patch.object(review_gate, "api", fake):
        return review_gate.evaluate(pull(), REVIEWER, writers=WRITERS)


class OnlyAReviewBlocks(unittest.TestCase):
    def test_a_later_comment_request_changes_does_not_override_a_pass(self) -> None:
        fake = FakeApi(
            reviews=[review(20001, "APPROVED", body=pass_body(), stamp="2026-12-06T00:00:00Z")],
            issue_comments=[issue_comment(COMMENT, "2026-12-06T00:10:00Z")],
        )
        ok, detail = verdict(fake)
        self.assertIs(ok, True, detail)
        self.assertIn("PASS", detail)

    def test_a_later_commit_comment_request_changes_does_not_override_a_pass(self) -> None:
        fake = FakeApi(
            reviews=[review(20002, "APPROVED", body=pass_body(), stamp="2026-12-06T00:00:00Z")],
            commit_comments=[issue_comment(COMMENT, "2026-12-06T00:10:00Z")],
        )
        ok, detail = verdict(fake)
        self.assertIs(ok, True, detail)
        self.assertIn("PASS", detail)

    def test_a_comment_request_changes_alone_is_not_a_verdict(self) -> None:
        ok, detail = verdict(FakeApi(issue_comments=[issue_comment(COMMENT)]))
        self.assertIs(ok, False, detail)
        self.assertIn("no verdict", detail)

    def test_a_commit_comment_request_changes_alone_is_not_a_verdict(self) -> None:
        ok, detail = verdict(FakeApi(commit_comments=[issue_comment(COMMENT)]))
        self.assertIs(ok, False, detail)
        self.assertIn("no verdict", detail)


class ThePassChannelsStillWork(unittest.TestCase):
    def test_a_pr_issue_comment_pass_still_passes(self) -> None:
        ok, detail = verdict(FakeApi(issue_comments=[issue_comment(PASS_COMMENT)]))
        self.assertIs(ok, True, detail)
        self.assertIn("pass", detail.lower())

    def test_a_commit_comment_pass_still_passes(self) -> None:
        ok, detail = verdict(FakeApi(commit_comments=[issue_comment(PASS_COMMENT)]))
        self.assertIs(ok, True, detail)
        self.assertIn("pass", detail.lower())


if __name__ == "__main__":
    unittest.main()
