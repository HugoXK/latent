"""A number the write bound drops must be visible, not silent (#237).

`verified_targets()` stops the scan from writing a delivery record for a card
that GitHub never closed (#225, S1). That bound is correct, but it is invisible:
the dropped number leaves no trace, and the job prints only
`close-record: ignore — no closed issue is targeted`, so in production the only
way to see the over-read is to diff the scan against GitHub's own answer by hand.

This file drives `close_record.main()` with the same event file and stubbed API
the production path uses, captures stdout, and asserts on the notices a dropped
number must leave behind. It also pins the `github_closing_issues()` docstring,
which still claimed the scan "proceeds alone" after a failed read — it does not,
it exits through `hold_unverified()`.

No `import test_close_record`: `gate-tests.sh` flattens the gate tests into one
directory, so importing that module would register its tests a second time and
turn `Ran 40` into 80.
"""

from __future__ import annotations

import contextlib
import io
import json
import os
import re
import tempfile
import unittest

import close_record

HEAD = "a" * 40
MERGE = "c" * 40


class NoticeTests(unittest.TestCase):
    """`main()` with a stub API; what it prints is what production would annotate."""

    def drive(self, body: str, closed_by_github: list[int]) -> str:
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

        def fake_api(path: str, method: str = "GET", data: object = None) -> object:
            if method != "GET":
                return {}
            if "/reviews" in path:
                return []
            if path.startswith("/issues/214/comments"):
                return [
                    {
                        "id": 9,
                        "user": {"login": "HugoXK-bot"},
                        "body": f"Verdict: PASS at {HEAD}\n",
                    }
                ]
            if "/comments" in path:
                return []
            card = re.fullmatch(r"/issues/(\d+)", path)
            if card:
                return {"number": int(card.group(1)), "state": "closed"}
            return {}

        def fake_graphql(_query: str, _variables: dict[str, object]) -> object:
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
        close_record.graphql = fake_graphql  # type: ignore[assignment]
        close_record.github_closing_issues = lambda pr: closed_by_github  # type: ignore[assignment]
        close_record.REPO = "HugoXK/latent"
        close_record.required_reviewer = lambda: "HugoXK-bot"  # type: ignore[assignment]
        os.environ["GITHUB_EVENT_PATH"] = handle.name
        captured = io.StringIO()
        try:
            with contextlib.redirect_stdout(captured):
                try:
                    close_record.main()
                except SystemExit:
                    pass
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
        return captured.getvalue()

    def notices(self, output: str) -> list[str]:
        return [line for line in output.splitlines() if "close-record: dropped #" in line]

    def test_a_dropped_number_is_named_in_a_notice(self) -> None:
        # The scan reads two closes; GitHub reports one. #213 is the over-read and
        # it must be named, not silently discarded.
        output = self.drive("Fixes #212\nFixes #213\n", [212])
        notices = self.notices(output)
        self.assertEqual(len(notices), 1, output)
        self.assertIn("#213", notices[0])
        self.assertIn("dropped", notices[0])
        self.assertNotIn("#212", notices[0], "the kept number was reported as dropped")

    def test_each_dropped_number_is_named_once_in_scan_order(self) -> None:
        # #213 is read twice in the body; the notice must not be printed twice.
        # `closing_issues()` returns the scanned numbers in its own order, and the
        # notices follow that order so a reader can compare the two lists directly.
        body = "Fixes #215\nFixes #213\nFixes #215\n"
        output = self.drive(body, [])
        notices = self.notices(output)
        self.assertEqual(len(notices), 2, output)
        for number in close_record.closing_issues(body):
            self.assertTrue(
                any(f"#{number}" in notice for notice in notices),
                f"#{number} was dropped without a notice: {output}",
            )
        self.assertEqual(notices[0].count("#213"), 1, notices[0])
        self.assertEqual(notices[1].count("#215"), 1, notices[1])

    def test_no_notice_when_the_bound_drops_nothing(self) -> None:
        output = self.drive("Fixes #212\nFixes #213\n", [212, 213])
        self.assertEqual(self.notices(output), [], output)

    def test_the_docstring_does_not_claim_the_scan_proceeds_alone(self) -> None:
        doc = close_record.github_closing_issues.__doc__ or ""
        self.assertNotIn("proceeds alone", doc)
        self.assertIn("hold_unverified", doc)


if __name__ == "__main__":
    unittest.main()
