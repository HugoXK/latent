"""Pin the head binding shared by the gate's two review channels (#481).

`review_gate.py` read the two channels with different parsers. The `COMMENTED`
channel accepted `Verdict: PASS` without asking whether the body named the head,
and the `APPROVED` channel extracted the sha with a whole-body regex, so a
`Verdict: PASS at <head>` pasted inside a code fence or a blockquote still
counted even though `parse_verdict` renders it as quoted content.

These cases are new on purpose: `test_review_gate.py` exists on the base branch,
and `test-integrity.sh` forbids editing a gate test that exists there. Each
`refused` case below is green on the unfixed tip (the gate returns a PASS it
should not), which is the red half the card asks for.
"""

from __future__ import annotations

import unittest
from unittest.mock import patch

import review_gate

HEAD = "a" * 40
STALE = "b" * 40


class FakeApi:
    def __init__(self, reviews: list[dict]) -> None:
        self.reviews = reviews

    def __call__(self, path: str, method: str = "GET", data=None):
        if "/files" in path:
            return [{"filename": "packages/core/src/state.ts"}]
        if "/pulls/" in path and "/reviews" in path:
            return self.reviews
        if "/issues/" in path and "/comments" in path:
            return []
        if "/commits/" in path and "/comments" in path:
            return []
        if "/commits/" in path:
            return {"author": {"login": "HugoXK"}}
        raise AssertionError(f"unexpected API path: {path}")


def pull() -> dict:
    return {
        "number": 7,
        "user": {"login": "HugoXK"},
        "head": {"sha": HEAD},
        "changed_files": 1,
    }


def checkable(verdict_line: str) -> str:
    return (
        f"{verdict_line}\n\n"
        "Diff review:\n"
        "- `packages/core/src/state.ts:12` — the guard returns early.\n"
        "- `packages/core/test/state.test.ts:40` — the case is red first.\n\n"
        "Ran: `pnpm check` -> `# pass 12`.\n"
    )


def review(state: str, body: str) -> dict:
    return {
        "id": 7000000001,
        "user": {"login": "HugoXK-bot"},
        "commit_id": HEAD,
        "state": state,
        "submitted_at": "2026-12-07T00:00:00Z",
        "body": body,
    }


class HeadBindingTests(unittest.TestCase):
    def evaluate(self, state: str, body: str) -> tuple[bool, str]:
        fake = FakeApi([review(state, body)])
        with patch.object(review_gate, "api", fake):
            return review_gate.evaluate(pull(), "HugoXK-bot")

    def test_a_commented_pass_without_a_sha_is_refused(self) -> None:
        ok, detail = self.evaluate("COMMENTED", checkable("Verdict: PASS"))
        self.assertFalse(ok, "a COMMENTED PASS that names no sha is not evidence")
        self.assertIn("no verdict", detail)

    def test_a_commented_pass_naming_an_older_sha_is_refused(self) -> None:
        ok, detail = self.evaluate(
            "COMMENTED", checkable(f"Verdict: PASS at {STALE}")
        )
        self.assertFalse(ok, "a COMMENTED PASS must name the head, not an old tree")
        self.assertIn("no verdict", detail)

    def test_a_commented_pass_with_the_head_only_in_a_fence_is_refused(self) -> None:
        body = checkable(f"```\n{HEAD}\n```\nVerdict: PASS")
        ok, detail = self.evaluate("COMMENTED", body)
        self.assertFalse(ok, "a fenced sha does not name the head for a prose verdict")
        self.assertIn("no verdict", detail)

    def test_a_commented_pass_with_the_head_only_in_a_quote_is_refused(self) -> None:
        body = checkable(f"> {HEAD}\nVerdict: PASS")
        ok, detail = self.evaluate("COMMENTED", body)
        self.assertFalse(ok, "a quoted sha does not name the head for a prose verdict")
        self.assertIn("no verdict", detail)

    def test_a_commented_pass_with_the_head_only_in_inline_code_is_refused(self) -> None:
        body = checkable(f"I read `{HEAD}` in the branch view.\nVerdict: PASS")
        ok, detail = self.evaluate("COMMENTED", body)
        self.assertFalse(ok, "an inline code span does not name the head for a prose verdict")
        self.assertIn("no verdict", detail)

    def test_a_commented_pass_naming_a_stale_sha_with_the_head_elsewhere_is_refused(
        self,
    ) -> None:
        body = checkable(
            f"The branch has moved to {HEAD} since I read it.\n"
            f"Verdict: PASS at {STALE}"
        )
        ok, detail = self.evaluate("COMMENTED", body)
        self.assertFalse(
            ok, "the verdict line's own sha must name the head, not an old tree"
        )
        self.assertIn("no verdict", detail)

    def test_an_approved_pass_naming_an_older_sha_is_refused(self) -> None:
        ok, detail = self.evaluate("APPROVED", checkable(f"Verdict: PASS at {STALE}"))
        self.assertFalse(ok, "the body sha decides for APPROVED too")
        self.assertIn(STALE, detail)
        self.assertIn(HEAD, detail)

    def test_a_fenced_pass_at_the_head_is_refused(self) -> None:
        body = checkable(f"```\nVerdict: PASS at {HEAD}\n```")
        ok, detail = self.evaluate("APPROVED", body)
        self.assertFalse(ok, "a verdict GitHub renders as code is quoted content")
        self.assertIn("body-names=none", detail)

    def test_a_commented_pass_at_the_head_still_passes(self) -> None:
        ok, detail = self.evaluate("COMMENTED", checkable(f"Verdict: PASS at {HEAD}"))
        self.assertTrue(ok, detail)

    def test_an_approved_pass_at_the_head_still_passes(self) -> None:
        ok, detail = self.evaluate("APPROVED", checkable(f"Verdict: PASS at {HEAD}"))
        self.assertTrue(ok, detail)


if __name__ == "__main__":
    unittest.main()
