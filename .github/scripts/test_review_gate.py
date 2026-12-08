"""Unit tests for the review gate's pure decision logic."""

from __future__ import annotations

import io
import os
import unittest
from contextlib import redirect_stdout
from unittest.mock import patch

import review_gate

HEAD = "a" * 40


class FakeApi:
    def __init__(
        self,
        reviews: list[dict] | None = None,
        issue_comments: list[dict] | None = None,
        commit_comments: list[dict] | None = None,
        files: list[dict] | None = None,
        head_author: str = "HugoXK",
    ) -> None:
        self.head_author = head_author
        self.reviews = reviews or []
        self.issue_comments = issue_comments or []
        self.commit_comments = commit_comments or []
        self.files = files or []

    def __call__(self, path: str, method: str = "GET", data=None):
        if "/files" in path:
            return self.files
        if "/pulls/" in path and "/reviews" in path:
            return self.reviews
        if "/issues/" in path and "/comments" in path:
            return self.issue_comments
        if "/commits/" in path and "/comments" in path:
            return self.commit_comments
        if "/commits/" in path:
            return {"author": {"login": self.head_author}}
        raise AssertionError(f"unexpected API path: {path}")


def pull(author: str = "HugoXK", changed_files: int = 1) -> dict:
    return {
        "number": 7,
        "user": {"login": author},
        "head": {"sha": HEAD},
        "changed_files": changed_files,
    }


class ParseTests(unittest.TestCase):
    def test_verdict_lines(self) -> None:
        self.assertEqual(review_gate.parse_verdict(f"Verdict: PASS at {HEAD}"), "PASS")
        self.assertEqual(
            review_gate.parse_verdict(f"Verdict: REQUEST_CHANGES at {HEAD}"),
            "REQUEST_CHANGES",
        )
        self.assertEqual(review_gate.parse_verdict("## Review — PASS"), "PASS")
        self.assertIsNone(review_gate.parse_verdict("looks good to me"))

    def test_a_withdrawal_that_quotes_the_old_verdict_parses_none(self) -> None:
        body = (
            "I withdraw my earlier approval. The text was:\n\n"
            f"Verdict: PASS at {HEAD}\n\n"
            "Ignore it."
        )
        self.assertIsNone(review_gate.parse_verdict(body))

    def test_a_quoted_verdict_in_a_blockquote_is_ignored(self) -> None:
        self.assertIsNone(review_gate.parse_verdict(f"> Verdict: PASS at {HEAD}"))

    def test_a_verdict_line_on_its_own_still_parses(self) -> None:
        self.assertEqual(
            review_gate.parse_verdict(f"Verdict: PASS at {HEAD}\n\nRan: pnpm check"),
            "PASS",
        )


class EvaluateTests(unittest.TestCase):
    def test_code_without_a_verdict_blocks(self) -> None:
        fake = FakeApi(files=[{"filename": "packages/core/src/state.ts"}])
        with patch.object(review_gate, "api", fake):
            ok, detail = review_gate.evaluate(pull(), "HugoXK-bot")
        self.assertFalse(ok)
        self.assertIn("no verdict", detail)

    def test_explicit_request_changes_blocks_docs(self) -> None:
        # #479: the blocking channel is a `CHANGES_REQUESTED` review. The old
        # fixture used a commit comment; that channel is PASS-only now, so the
        # block rule is exercised through the review object it applies to.
        fake = FakeApi(
            reviews=[
                {
                    "id": 30001,
                    "user": {"login": "HugoXK-bot"},
                    "state": "CHANGES_REQUESTED",
                    "commit_id": HEAD,
                    "submitted_at": "2026-11-25T00:00:00Z",
                    "body": f"Verdict: REQUEST_CHANGES at {HEAD}",
                }
            ],
            files=[{"filename": "docs/review.md"}],
        )
        with patch.object(review_gate, "api", fake):
            ok, detail = review_gate.evaluate(pull(), "HugoXK-bot")
        self.assertFalse(ok)
        self.assertIn("REQUEST_CHANGES", detail)

    def test_explicit_approval_passes_code(self) -> None:
        fake = FakeApi(
            reviews=[
                {
                    "user": {"login": "HugoXK-bot"},
                    "commit_id": HEAD,
                    "state": "APPROVED",
                    "submitted_at": "2026-11-25T00:00:00Z",
                    "body": (
                        f"Verdict: PASS at {HEAD}\n\n"
                        "Diff review:\n"
                        "- `packages/core/src/state.ts:12` — the guard returns early.\n"
                        "- `packages/core/test/state.test.ts:40` — the case is red first.\n\n"
                        "Ran: `pnpm check` -> `# pass 12`.\n"
                    ),
                }
            ],
            files=[{"filename": "packages/core/src/state.ts"}],
        )
        with patch.object(review_gate, "api", fake):
            ok, detail = review_gate.evaluate(pull(), "HugoXK-bot")
        self.assertTrue(ok)
        self.assertIn("PASS", detail)


    def test_an_approval_must_name_the_head_in_its_body(self) -> None:
        """#429 AC2: the object's commit_id is not evidence; the body sha is."""
        stale = "b" * 40
        body = (
            f"Verdict: PASS at {stale}\n\n"
            "Diff review:\n"
            "- `packages/core/src/state.ts:12` — the guard returns early.\n"
            "- `packages/core/test/state.test.ts:40` — the case is red first.\n\n"
            "Ran: `pnpm check` -> `# pass 12`.\n"
        )
        fake = FakeApi(
            reviews=[
                {
                    "id": 6200332609,
                    "user": {"login": "HugoXK-bot"},
                    "commit_id": HEAD,
                    "state": "APPROVED",
                    "submitted_at": "2026-11-25T00:00:00Z",
                    "body": body,
                }
            ],
            files=[{"filename": "packages/core/src/state.ts"}],
        )
        with patch.object(review_gate, "api", fake):
            ok, detail = review_gate.evaluate(pull(), "HugoXK-bot")
        self.assertFalse(ok)
        self.assertIn(stale, detail)
        self.assertIn(HEAD, detail)
        self.assertIn("6200332609", detail)

        fake.reviews[0]["body"] = body.replace(stale, HEAD)
        with patch.object(review_gate, "api", fake):
            ok, detail = review_gate.evaluate(pull(), "HugoXK-bot")
        self.assertTrue(ok)


    def test_an_approval_may_use_the_heading_form(self) -> None:
        """#429: the repository accepts `## Review — PASS`; approvals name the sha too."""
        body = (
            f"## Review — PASS at {HEAD[:7]}\n\n"
            "Diff review:\n"
            "- `packages/core/src/state.ts:12` — the guard returns early.\n"
            "- `packages/core/test/state.test.ts:40` — the case is red first.\n\n"
            "Ran: `pnpm check` -> `# pass 12`.\n"
        )
        fake = FakeApi(
            reviews=[
                {
                    "id": 1,
                    "user": {"login": "HugoXK-bot"},
                    "commit_id": HEAD,
                    "state": "APPROVED",
                    "submitted_at": "2026-11-25T00:00:00Z",
                    "body": body,
                }
            ],
            files=[{"filename": "packages/core/src/state.ts"}],
        )
        with patch.object(review_gate, "api", fake):
            ok, detail = review_gate.evaluate(pull(), "HugoXK-bot")
        self.assertTrue(ok, detail)

    def test_an_approval_without_a_verdict_sha_is_refused(self) -> None:
        """#429 AC3: an APPROVED body without the sha fails closed and says why."""
        fake = FakeApi(
            reviews=[
                {
                    "id": 6200332610,
                    "user": {"login": "HugoXK-bot"},
                    "commit_id": HEAD,
                    "state": "APPROVED",
                    "submitted_at": "2026-11-25T00:00:00Z",
                    "body": "LGTM",
                }
            ],
            files=[{"filename": "packages/core/src/state.ts"}],
        )
        with patch.object(review_gate, "api", fake):
            ok, detail = review_gate.evaluate(pull(), "HugoXK-bot")
        self.assertFalse(ok)
        self.assertIn("6200332610", detail)
        self.assertIn(HEAD, detail)

    def test_an_approval_with_an_empty_body_blocks(self) -> None:
        fake = FakeApi(
            reviews=[
                {
                    "user": {"login": "HugoXK-bot"},
                    "commit_id": HEAD,
                    "state": "APPROVED",
                    "submitted_at": "2026-11-25T00:00:00Z",
                }
            ],
            files=[{"filename": "packages/core/src/state.ts"}],
        )
        with patch.object(review_gate, "api", fake):
            ok, detail = review_gate.evaluate(pull(), "HugoXK-bot")
        self.assertFalse(ok)
        self.assertIn("no verdict", detail)
        self.assertIn("state=APPROVED", detail)
        self.assertIn("body-names=none", detail)
        self.assertIn(HEAD, detail)

    def test_reviewer_cannot_approve_its_own_tip(self) -> None:
        fake = FakeApi(files=[{"filename": "docs/review.md"}])
        with patch.object(review_gate, "api", fake):
            ok, detail = review_gate.evaluate(pull(author="HugoXK-bot"), "HugoXK-bot")
        self.assertFalse(ok)
        self.assertIn("identities must be separate", detail)

    def test_reviewer_authored_head_commit_blocks(self) -> None:
        fake = FakeApi(
            files=[{"filename": "packages/core/src/state.ts"}],
            head_author="HugoXK-bot",
        )
        with patch.object(review_gate, "api", fake):
            ok, detail = review_gate.evaluate(pull(), "HugoXK-bot")
        self.assertFalse(ok)
        self.assertIn("head commit", detail)

    def test_docs_only_without_verdict_blocks(self) -> None:
        fake = FakeApi(files=[{"filename": "docs/review.md"}])
        with patch.object(review_gate, "api", fake):
            ok, detail = review_gate.evaluate(pull(), "HugoXK-bot")
        self.assertFalse(ok)
        self.assertIn("no verdict", detail)


class EventTests(unittest.TestCase):
    def test_commit_comment_maps_to_open_pulls(self) -> None:
        payload = {"comment": {"commit_id": HEAD}}

        def fake_api(path, method="GET", data=None):
            self.assertIn(f"/commits/{HEAD}/pulls", path)
            return [
                {"number": 7, "state": "open"},
                {"number": 8, "state": "closed"},
            ]

        with patch.dict(os.environ, {"GITHUB_EVENT_NAME": "commit_comment"}):
            with patch.object(review_gate, "api", fake_api):
                self.assertEqual(review_gate.pull_numbers(payload), [7])


class PublishTests(unittest.TestCase):
    def test_refreshes_the_summary_at_the_same_conclusion(self) -> None:
        calls = []

        def fake_api(path, method="GET", data=None):
            calls.append((path, method, data))
            return {}

        current = {
            "id": 99,
            "status": "completed",
            "conclusion": "failure",
            "output": {"summary": "no verdict"},
        }
        with patch.object(review_gate, "latest_check", return_value=current):
            with patch.object(review_gate, "api", fake_api):
                # The double models a write as `{}`; the id contract itself is
                # covered by test_a_write_without_an_id_fails_the_run.
                review_gate.publish_check(
                    pull(), False, "REQUEST_CHANGES at aaaaaaa", require_id=False
                )
        self.assertTrue(
            any(
                method == "PATCH" and path == "/check-runs/99"
                for path, method, _ in calls
            )
        )

    def test_an_unchanged_summary_is_not_repainted(self) -> None:
        calls = []

        def fake_api(path, method="GET", data=None):
            calls.append((path, method, data))
            return {}

        current = {
            "id": 99,
            "status": "completed",
            "conclusion": "failure",
            "output": {"summary": "same reason"},
        }
        with patch.object(review_gate, "latest_check", return_value=current):
            with patch.object(review_gate, "api", fake_api):
                review_gate.publish_check(pull(), False, "same reason")
        self.assertEqual(calls, [])


    def test_a_write_without_an_id_fails_the_run(self) -> None:
        calls = []

        def fake_api(path, method="GET", data=None):
            calls.append((path, method, data))
            return {}

        out = io.StringIO()
        with patch.object(review_gate, "latest_check", return_value=None):
            with patch.object(review_gate, "api", fake_api):
                with redirect_stdout(out):
                    with self.assertRaises(SystemExit) as raised:
                        review_gate.publish_check(pull(), True, "PASS at aaaaaaa")
        self.assertEqual(raised.exception.code, 1)
        self.assertIn("no check id", out.getvalue())
        self.assertNotIn("::warning", out.getvalue())


class StrangerTests(unittest.TestCase):
    def test_a_stranger_commit_comment_does_not_count(self) -> None:
        fake = FakeApi(
            commit_comments=[
                {
                    "user": {"login": "stranger"},
                    "created_at": "2026-11-25T00:00:00Z",
                    "body": f"Verdict: PASS at {HEAD}",
                }
            ],
            files=[{"filename": "packages/core/src/state.ts"}],
        )
        with patch.object(review_gate, "api", fake):
            ok, detail = review_gate.evaluate(pull(), "HugoXK-bot")
        self.assertFalse(ok)
        self.assertIn("no verdict", detail)


if __name__ == "__main__":
    unittest.main()

class PullNumberTests(unittest.TestCase):
    def test_one_sha_on_several_open_prs_is_refused(self) -> None:
        pulls = [{"number": 1, "state": "open"}, {"number": 2, "state": "open"}]
        payload = {"comment": {"commit_id": HEAD}}
        with patch.dict(os.environ, {"GITHUB_EVENT_NAME": "commit_comment"}):
            with patch.object(review_gate, "api", lambda path, method="GET", data=None: pulls):
                self.assertEqual(review_gate.pull_numbers(payload), [])

    def test_one_sha_on_exactly_one_open_pr_is_attributed(self) -> None:
        pulls = [{"number": 7, "state": "open"}]
        payload = {"comment": {"commit_id": HEAD}}
        with patch.dict(os.environ, {"GITHUB_EVENT_NAME": "commit_comment"}):
            with patch.object(review_gate, "api", lambda path, method="GET", data=None: pulls):
                self.assertEqual(review_gate.pull_numbers(payload), [7])
