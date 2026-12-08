"""An owner approval comment must be readable as it was written (#560).

`owner_approval_error` (#552) reads the comment's current `body`. GitHub also
returns `created_at` and `updated_at`, and the check ignored both, so an owner
could approve head A, the branch could move to head B, and an edit to the same
comment would retroactively bind the approval to B. The approval would be a
signature on a string that changed after it was given.

The rule is the fact of an edit, not its diff: a whitespace-only edit is still
an edit, so the check must not compare bodies.

A new file, not an edit of `test_pr_lint_owner_approval_binds_head.py`: those
twelve cases are the frozen baseline and stay untouched.
"""

from __future__ import annotations

import base64
import contextlib
import io
import json
import os
import unittest
from unittest import mock

os.environ.setdefault("GITHUB_REPOSITORY", "HugoXK/latent")
os.environ.setdefault("PR", "1")

import pr_lint
from test_pr_lint import ADR, ADR_FILE, body

HEAD = "cd7aa46e3feadbff9422e1beee6d3d41633250de"
COMMENT = "7498211365"
POLICY = {"writers": ["HugoXK", "HugoXK-bot"], "requiredPass": "HugoXK-bot"}
POLICY_PATH = "/contents/.github/agent/review-policy.json?ref=base-sha"

CREATED = "2026-12-07T22:31:31Z"
EDITED = "2026-12-07T22:35:00Z"


def run(
    text: str,
    body_text: str,
    created: str = CREATED,
    updated: str | None = None,
) -> tuple[int, str]:
    pull = {
        "user": {"login": "dev"},
        "body": text,
        "changed_files": 1,
        "base": {"sha": "base-sha"},
        "head": {"sha": HEAD},
    }

    def fake_api(path: str) -> dict[str, object]:
        if path == "/pulls/1":
            return pull
        if path == POLICY_PATH:
            raw = json.dumps(POLICY).encode()
            return {"content": base64.b64encode(raw).decode(), "encoding": "base64"}
        if path.startswith("/contents/"):
            return {"sha": "base"}
        if path == f"/issues/comments/{COMMENT}":
            return {
                "body": body_text,
                "user": {"login": "HugoXK"},
                "created_at": created,
                "updated_at": updated if updated is not None else created,
            }
        raise AssertionError("unexpected api call: " + path)

    out = io.StringIO()
    code = 0
    with mock.patch.object(pr_lint, "api", side_effect=fake_api), mock.patch.object(
        pr_lint, "all_files", return_value=[ADR_FILE]
    ), mock.patch.object(pr_lint, "PR", "1"), mock.patch.object(pr_lint, "TOKEN", "t"):
        with contextlib.redirect_stdout(out):
            try:
                pr_lint.main()
            except SystemExit as exc:
                code = int(exc.code or 0)
    return code, out.getvalue()


def t3() -> str:
    return body("T3", adr=ADR, owner=f"{COMMENT} at {CREATED}")


class AnEditedCommentCannotBind(unittest.TestCase):
    def test_an_edit_that_names_the_new_head_is_refused(self) -> None:
        # The hole: written for an older head, edited after the branch moved, and
        # the current body names the head being reviewed.
        code, out = run(t3(), f"approved at {HEAD}", updated=EDITED)
        self.assertEqual(code, 1)
        self.assertIn("was edited", out)
        self.assertIn(COMMENT, out)

    def test_a_whitespace_only_edit_is_still_an_edit(self) -> None:
        code, out = run(t3(), f"approved at {HEAD} ", updated=EDITED)
        self.assertEqual(code, 1)
        self.assertIn("was edited", out)

    def test_an_unedited_comment_naming_the_head_still_passes(self) -> None:
        code, out = run(t3(), f"approved at {HEAD}")
        self.assertEqual(code, 0, out)
        self.assertIn("pr-lint: PASS", out)

    def test_an_unedited_comment_naming_an_older_head_still_fails_on_the_head(self) -> None:
        code, out = run(t3(), "approved at 48700e7b")
        self.assertEqual(code, 1)
        self.assertIn("does not name the head sha", out)


if __name__ == "__main__":
    unittest.main()
