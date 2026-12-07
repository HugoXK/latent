"""#278: a mixed state fails closed, and only two records retire a block.

`#274` merged at 00:25:36Z while an unresolved `CHANGES_REQUESTED` sat at the same
head SHA: Seat 2's block at 00:23:14Z, Seat 1's `APPROVED` at 00:23:49Z, so
`newest_verdict` took the later verdict and the earlier block disappeared with no
record that it had existed. These cases pin the rule that replaces last-wins: a
`CHANGES_REQUESTED` at the head SHA blocks until the newest PASS names that review
object (`Supersedes: <review-id>`) **and** a human records the dismissal
(`Dismiss: <review-id> at <40-hex sha>`); a later PASS alone never retires a block.
"""

from __future__ import annotations

import unittest
from unittest.mock import patch

import review_gate

HEAD = "a" * 40
STALE = "b" * 40
REVIEWER = "HugoXK-bot"
HUMAN = "HugoXK"
WRITERS = (HUMAN, REVIEWER)


def review(
    review_id: int,
    state: str,
    *,
    body: str = "",
    login: str = REVIEWER,
    commit_id: str = HEAD,
    stamp: str = "2026-12-06T00:00:00Z",
) -> dict:
    return {
        "id": review_id,
        "user": {"login": login},
        "state": state,
        "commit_id": commit_id,
        "submitted_at": stamp,
        "body": body,
    }


def pass_body(*, supersedes: tuple[int, ...] = (), head: str = HEAD) -> str:
    """A PASS that is checkable on its own terms (`#386`), plus its supersedes."""
    lines = [
        f"Verdict: PASS at {head}",
        "",
        "Diff review:",
        "- `packages/core/src/state.ts:12` — the guard returns early.",
        "- `packages/core/test/state.test.ts:40` — the case is red first.",
        "",
        "Addressed: the earlier block is retired by the two records below.",
    ]
    lines.extend(f"Supersedes: {review_id}" for review_id in supersedes)
    lines.extend(["", "Ran: `pnpm check` -> `# pass 12`.", ""])
    return "\n".join(lines)


def dismiss(review_id: int, *, sha: str = HEAD, login: str = HUMAN) -> dict:
    return {
        "user": {"login": login},
        "created_at": "2026-12-06T00:05:00Z",
        "body": f"Dismiss: {review_id} at {sha}",
    }


class FakeApi:
    def __init__(
        self,
        reviews: list[dict] | None = None,
        issue_comments: list[dict] | None = None,
        files: list[dict] | None = None,
        head_author: str = "HugoXK",
    ) -> None:
        self.head_author = head_author
        self.reviews = reviews or []
        self.issue_comments = issue_comments or []
        self.files = files or [{"filename": "packages/core/src/state.ts"}]

    def __call__(self, path: str, method: str = "GET", data=None):
        if "/files" in path:
            return self.files
        if "/pulls/" in path and "/reviews" in path:
            return self.reviews
        if "/issues/" in path and "/comments" in path:
            return self.issue_comments
        if "/commits/" in path and "/comments" in path:
            return []
        if "/commits/" in path:
            return {"author": {"login": self.head_author}}
        raise AssertionError(f"unexpected API path: {path}")


def pull() -> dict:
    return {
        "number": 7,
        "user": {"login": HUMAN},
        "head": {"sha": HEAD},
        "changed_files": 1,
    }


def verdict(fake: FakeApi) -> tuple[bool | None, str]:
    with patch.object(review_gate, "api", fake):
        return review_gate.evaluate(pull(), REVIEWER, writers=WRITERS)


class MixedStateTests(unittest.TestCase):
    """AC1: an unresolved block at the head SHA fails closed."""

    def test_mixed_state_without_supersede_blocks(self) -> None:
        fake = FakeApi(
            reviews=[
                review(10001, "CHANGES_REQUESTED", stamp="2026-12-06T00:00:00Z"),
                review(
                    10002,
                    "APPROVED",
                    body=pass_body(),
                    stamp="2026-12-06T00:10:00Z",
                ),
            ]
        )
        ok, detail = verdict(fake)
        self.assertIs(ok, False)
        self.assertIn("mixed state", detail)

    def test_mixed_state_with_valid_supersede_passes(self) -> None:
        fake = FakeApi(
            reviews=[
                review(10001, "CHANGES_REQUESTED", stamp="2026-12-06T00:00:00Z"),
                review(
                    10002,
                    "APPROVED",
                    body=pass_body(supersedes=(10001,)),
                    stamp="2026-12-06T00:10:00Z",
                ),
            ],
            issue_comments=[dismiss(10001)],
        )
        ok, detail = verdict(fake)
        self.assertIs(ok, True, detail)

    def test_two_blocks_one_supersede_blocks(self) -> None:
        fake = FakeApi(
            reviews=[
                review(10001, "CHANGES_REQUESTED", stamp="2026-12-06T00:00:00Z"),
                review(10002, "CHANGES_REQUESTED", stamp="2026-12-06T00:01:00Z"),
                review(
                    10003,
                    "APPROVED",
                    body=pass_body(supersedes=(10001,)),
                    stamp="2026-12-06T00:10:00Z",
                ),
            ],
            issue_comments=[dismiss(10001)],
        )
        ok, detail = verdict(fake)
        self.assertIs(ok, False)
        self.assertIn("mixed state", detail)
        self.assertIn("10002", detail)

    def test_two_blocks_both_superseded_passes(self) -> None:
        fake = FakeApi(
            reviews=[
                review(10001, "CHANGES_REQUESTED", stamp="2026-12-06T00:00:00Z"),
                review(10002, "CHANGES_REQUESTED", stamp="2026-12-06T00:01:00Z"),
                review(
                    10003,
                    "APPROVED",
                    body=pass_body(supersedes=(10001, 10002)),
                    stamp="2026-12-06T00:10:00Z",
                ),
            ],
            issue_comments=[dismiss(10001), dismiss(10002)],
        )
        ok, detail = verdict(fake)
        self.assertIs(ok, True, detail)


class GrammarTests(unittest.TestCase):
    """AC2: the marker is a whole line, never prose a renderer hides."""

    def test_supersede_in_fence_does_not_count(self) -> None:
        body = "The retired block:\n\n```\nSupersedes: 10001\n```\n"
        self.assertIsNone(review_gate.parse_supersede(body))

    def test_supersede_in_blockquote_does_not_count(self) -> None:
        self.assertIsNone(review_gate.parse_supersede("> Supersedes: 10001"))

    def test_supersede_with_trailing_prose_does_not_count(self) -> None:
        self.assertIsNone(
            review_gate.parse_supersede("Supersedes: 10001 because the block was answered")
        )

    def test_supersede_line_parses(self) -> None:
        self.assertEqual(
            review_gate.parse_supersede("Diff review:\n\nSupersedes: 10001\n"), 10001
        )


class ResolutionTests(unittest.TestCase):
    """AC3: an id must resolve to that review object; a string is not a credential."""

    def test_supersede_of_missing_review_blocks(self) -> None:
        fake = FakeApi(
            reviews=[
                review(10001, "CHANGES_REQUESTED", stamp="2026-12-06T00:00:00Z"),
                review(
                    10002,
                    "APPROVED",
                    body=pass_body(supersedes=(99999,)),
                    stamp="2026-12-06T00:10:00Z",
                ),
            ],
            issue_comments=[dismiss(99999)],
        )
        ok, detail = verdict(fake)
        self.assertIs(ok, False)
        self.assertIn("mixed state", detail)

    def test_supersede_of_foreign_review_blocks(self) -> None:
        fake = FakeApi(
            reviews=[
                review(10001, "CHANGES_REQUESTED", stamp="2026-12-06T00:00:00Z"),
                review(
                    10002,
                    "CHANGES_REQUESTED",
                    login="someone-else",
                    stamp="2026-12-06T00:01:00Z",
                ),
                review(
                    10003,
                    "APPROVED",
                    body=pass_body(supersedes=(10002,)),
                    stamp="2026-12-06T00:10:00Z",
                ),
            ],
            issue_comments=[dismiss(10002)],
        )
        ok, detail = verdict(fake)
        self.assertIs(ok, False)
        self.assertIn("mixed state", detail)

    def test_supersede_of_an_approved_review_blocks(self) -> None:
        fake = FakeApi(
            reviews=[
                review(10001, "CHANGES_REQUESTED", stamp="2026-12-06T00:00:00Z"),
                review(
                    10002,
                    "APPROVED",
                    body=pass_body(),
                    stamp="2026-12-06T00:01:00Z",
                ),
                review(
                    10003,
                    "APPROVED",
                    body=pass_body(supersedes=(10002,)),
                    stamp="2026-12-06T00:10:00Z",
                ),
            ],
            issue_comments=[dismiss(10002)],
        )
        ok, detail = verdict(fake)
        self.assertIs(ok, False)
        self.assertIn("mixed state", detail)


class DismissRecordTests(unittest.TestCase):
    """AC4: a human dismissal is a record at this head, not a promise."""

    def test_human_dismiss_record_allows_supersede(self) -> None:
        fake = FakeApi(
            reviews=[
                review(10001, "CHANGES_REQUESTED", stamp="2026-12-06T00:00:00Z"),
                review(
                    10002,
                    "APPROVED",
                    body=pass_body(supersedes=(10001,)),
                    stamp="2026-12-06T00:10:00Z",
                ),
            ],
            issue_comments=[dismiss(10001, sha=HEAD)],
        )
        ok, detail = verdict(fake)
        self.assertIs(ok, True, detail)

    def test_dismiss_record_at_another_sha_blocks(self) -> None:
        fake = FakeApi(
            reviews=[
                review(10001, "CHANGES_REQUESTED", stamp="2026-12-06T00:00:00Z"),
                review(
                    10002,
                    "APPROVED",
                    body=pass_body(supersedes=(10001,)),
                    stamp="2026-12-06T00:10:00Z",
                ),
            ],
            issue_comments=[dismiss(10001, sha=STALE)],
        )
        ok, detail = verdict(fake)
        self.assertIs(ok, False)
        self.assertIn("mixed state", detail)

    def test_dismiss_record_by_the_reviewer_login_blocks(self) -> None:
        fake = FakeApi(
            reviews=[
                review(10001, "CHANGES_REQUESTED", stamp="2026-12-06T00:00:00Z"),
                review(
                    10002,
                    "APPROVED",
                    body=pass_body(supersedes=(10001,)),
                    stamp="2026-12-06T00:10:00Z",
                ),
            ],
            issue_comments=[dismiss(10001, login=REVIEWER)],
        )
        ok, detail = verdict(fake)
        self.assertIs(ok, False)
        self.assertIn("mixed state", detail)

    def test_reviewer_supersede_alone_blocks(self) -> None:
        """The reviewer cannot retire its own block: the human record is required."""
        fake = FakeApi(
            reviews=[
                review(10001, "CHANGES_REQUESTED", stamp="2026-12-06T00:00:00Z"),
                review(
                    10002,
                    "APPROVED",
                    body=pass_body(supersedes=(10001,)),
                    stamp="2026-12-06T00:10:00Z",
                ),
            ]
        )
        ok, detail = verdict(fake)
        self.assertIs(ok, False)
        self.assertIn("mixed state", detail)


if __name__ == "__main__":
    unittest.main()
