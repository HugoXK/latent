"""A T3 owner approval has to name the head it was given for, and be the owner's (#552).

`pr-lint` used to check the shape of the `- Owner approval: <comment id> at <ISO Z>`
line and never read the comment, so a signature written for an older commit kept a
T3 green after the branch moved. `AGENTS.md` says a new commit voids a verdict and
ADR 0080 binds one to a head sha; this pins the check that makes the line mean the
same thing.

Reading the comment is not enough on its own: its text is a string the pull request
author can also write on their own branch, so the author of the comment has to be an
owner from `.github/agent/review-policy.json` (#552 review).

The reproduction is `#545` on 2026-12-07: comment `7498211365` named `48700e7b`,
the head moved to `cd7aa46e`, and `pr-lint` passed at the newer head.

A new file, not an edit of `test_pr_lint.py`: `test-integrity.sh` freezes the tests
that exist on the base branch. The body and file helpers come from that module so
the two cannot drift.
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

OLD_HEAD = "48700e7b8a1815087ff42e5da93d20893965d647"
NEW_HEAD = "cd7aa46e3feadbff9422e1beee6d3d41633250de"
COMMENT = "7498211365"
POLICY = {"writers": ["HugoXK", "HugoXK-bot"], "requiredPass": "HugoXK-bot"}
POLICY_PATH = "/contents/.github/agent/review-policy.json?ref=base-sha"


def run(
    text: str,
    comments: dict[str, tuple[str, str]],
    head: str = NEW_HEAD,
    policy: dict[str, object] | None = None,
) -> tuple[int, str]:
    """Run `main()` with one pull request, one head and a stub comment table.

    `comments` maps a comment id to `(login, body)`; the login is what the real API
    returns under `user.login`.
    """
    pull = {
        "user": {"login": "dev"},
        "body": text,
        "changed_files": 1,
        "base": {"sha": "base-sha"},
        "head": {"sha": head},
    }
    policy_doc = POLICY if policy is None else policy

    def fake_api(path: str) -> dict[str, object]:
        if path == "/pulls/1":
            return pull
        if path == POLICY_PATH:
            raw = json.dumps(policy_doc).encode()
            return {"content": base64.b64encode(raw).decode(), "encoding": "base64"}
        if path.startswith("/contents/"):
            return {"sha": "base"}
        if path.startswith("/issues/comments/"):
            comment_id = path.rsplit("/", 1)[1]
            if comment_id not in comments:
                raise pr_lint.NotFound("GitHub API 404 " + path)
            login, text_body = comments[comment_id]
            return {"body": text_body, "user": {"login": login}}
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


def t3(comment_id: str = COMMENT) -> str:
    return body("T3", adr=ADR, owner=f"{comment_id} at 2026-12-07T22:31:31Z")


class BindsToTheHead(unittest.TestCase):
    def test_a_comment_naming_the_head_passes(self) -> None:
        code, out = run(
            t3(), {COMMENT: ("HugoXK", f"Approval scope: this head only — `{NEW_HEAD}`")}
        )
        self.assertEqual(code, 0, out)
        self.assertIn("pr-lint: PASS", out)

    def test_a_comment_naming_an_older_head_fails(self) -> None:
        # The #545 reproduction: the line is well formed, the comment is the owner's,
        # and the commit it names is not the one being reviewed.
        code, out = run(t3(), {COMMENT: ("HugoXK", f"Approval scope: this head only — `{OLD_HEAD}`")})
        self.assertEqual(code, 1)
        self.assertIn("does not name the head sha", out)
        self.assertIn(NEW_HEAD, out)

    def test_a_seven_character_prefix_is_enough(self) -> None:
        code, out = run(t3(), {COMMENT: ("HugoXK", f"approved at {NEW_HEAD[:7]}")})
        self.assertEqual(code, 0, out)

    def test_a_comment_naming_no_sha_fails(self) -> None:
        code, out = run(t3(), {COMMENT: ("HugoXK", "looks good to me")})
        self.assertEqual(code, 1)
        self.assertIn("does not name the head sha", out)

    def test_a_hex_word_of_the_right_length_is_not_a_sha(self) -> None:
        code, out = run(t3(), {COMMENT: ("HugoXK", "approved, see deadbeefcafe for context")})
        self.assertEqual(code, 1)
        self.assertIn("does not name the head sha", out)


class WrittenByTheOwner(unittest.TestCase):
    def test_a_reviewer_bot_cannot_sign(self) -> None:
        code, out = run(t3(), {COMMENT: ("HugoXK-bot", f"approved at {NEW_HEAD}")})
        self.assertEqual(code, 1)
        self.assertIn("is written by HugoXK-bot", out)
        self.assertIn("cannot sign", out)

    def test_the_pull_request_author_cannot_sign_their_own_t3(self) -> None:
        # The forgery the review named: the author comments the head sha on their own
        # branch and quotes the id in the body.
        code, out = run(t3(), {COMMENT: ("dev", f"signoff for {NEW_HEAD}")})
        self.assertEqual(code, 1)
        self.assertIn("is written by dev", out)

    def test_a_policy_with_no_owner_identity_fails_closed(self) -> None:
        code, out = run(
            t3(),
            {COMMENT: ("HugoXK", f"approved at {NEW_HEAD}")},
            policy={"writers": ["HugoXK-bot"]},
        )
        self.assertEqual(code, 1)
        self.assertIn("no owner identity", out)


class MissingOrBrokenComment(unittest.TestCase):
    def test_a_missing_comment_fails_and_says_so(self) -> None:
        code, out = run(t3(), {})
        self.assertEqual(code, 1)
        self.assertIn("does not exist", out)

    def test_the_line_is_still_required_at_all(self) -> None:
        code, out = run(body("T3", adr=ADR), {})
        self.assertEqual(code, 1)
        self.assertIn("needs an owner approval line", out)

    def test_a_server_error_is_not_a_verdict(self) -> None:
        pull = {
            "user": {"login": "dev"},
            "body": t3(),
            "changed_files": 1,
            "base": {"sha": "base-sha"},
            "head": {"sha": NEW_HEAD},
        }

        def fake_api(path: str) -> dict[str, object]:
            if path == "/pulls/1":
                return pull
            if path.startswith("/contents/"):
                return {"sha": "base"}
            raise RuntimeError("GitHub API 500 " + path)

        with mock.patch.object(pr_lint, "api", side_effect=fake_api), mock.patch.object(
            pr_lint, "all_files", return_value=[ADR_FILE]
        ), mock.patch.object(pr_lint, "PR", "1"), mock.patch.object(
            pr_lint, "TOKEN", "t"
        ), contextlib.redirect_stdout(io.StringIO()):
            with self.assertRaises(RuntimeError):
                pr_lint.main()


class NoHeadToBind(unittest.TestCase):
    def test_a_payload_without_a_head_sha_falls_back_to_the_shape_rule(self) -> None:
        # `/pulls/{n}` always carries head.sha, so this is the stale-payload case,
        # not an escape: a caller cannot remove the field from the API response. It
        # is also what a frozen fixture in `test_pr_lint.py` builds, and
        # `test-integrity.sh` forbids editing that file.
        pull = {
            "user": {"login": "dev"},
            "body": t3(),
            "changed_files": 1,
            "base": {"sha": "base-sha"},
        }

        def fake_api(path: str) -> dict[str, object]:
            if path == "/pulls/1":
                return pull
            if path.startswith("/contents/"):
                return {"sha": "base"}
            raise AssertionError("unexpected api call: " + path)

        out = io.StringIO()
        code = 0
        with mock.patch.object(pr_lint, "api", side_effect=fake_api), mock.patch.object(
            pr_lint, "all_files", return_value=[ADR_FILE]
        ), mock.patch.object(pr_lint, "PR", "1"), mock.patch.object(
            pr_lint, "TOKEN", "t"
        ), contextlib.redirect_stdout(out):
            try:
                pr_lint.main()
            except SystemExit as exc:
                code = int(exc.code or 0)
        self.assertEqual(code, 0, out.getvalue())


if __name__ == "__main__":
    unittest.main()
