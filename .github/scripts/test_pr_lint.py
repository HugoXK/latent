"""Unit tests for the tier-checkable pr-lint rules (#157).

The three rejected bodies are A1; the accepted bodies are A2. `pr_lint.api` and
`pr_lint.all_files` are stubbed and `PR`/`TOKEN` are set before `main()`, so no
test touches the network.
"""

from __future__ import annotations

import contextlib
import io
import os
import unittest
from unittest import mock

# pr_lint reads these at import time; the gate runs the test from a flat temp
# directory, where the workflow's environment is the only source.
os.environ.setdefault("GITHUB_REPOSITORY", "HugoXK/latent")
os.environ.setdefault("PR", "1")

import pr_lint

BASE_BODY = """\
Fixes #157

## What and why

Change.

## Evidence

Ran: the tests below.
Not run: nothing.

## Risk tier

- [x] {tier}
"""


def body(tier: str, adr: str | None = None, owner: str | None = None) -> str:
    text = BASE_BODY.format(tier=tier)
    if adr is not None:
        text = text.replace("- [x] %s" % tier, "- [x] %s\n- ADR: %s" % (tier, adr))
    if owner is not None:
        text = text.replace("- [x] %s" % tier, "- [x] %s\n- Owner approval: %s" % (tier, owner))
    return text


def run(
    text: str,
    files: list[dict[str, str]] | None = None,
    base_adr: bool = False,
) -> tuple[int, str]:
    files = files or []
    pull = {
        "user": {"login": "dev"},
        "body": text,
        "changed_files": len(files),
        "base": {"sha": "base-sha"},
    }

    def fake_api(path: str):
        if path == "/pulls/1":
            return pull
        if path.startswith("/contents/"):
            if base_adr:
                return {"sha": "base"}
            raise pr_lint.NotFound("GitHub API 404 " + path)
        raise AssertionError("unexpected api call: " + path)

    out = io.StringIO()
    code = 0
    with mock.patch.object(pr_lint, "api", side_effect=fake_api), mock.patch.object(
        pr_lint, "all_files", return_value=files
    ), mock.patch.object(pr_lint, "PR", "1"), mock.patch.object(pr_lint, "TOKEN", "t"):
        with contextlib.redirect_stdout(out):
            try:
                pr_lint.main()
            except SystemExit as exc:
                code = int(exc.code or 0)
    return code, out.getvalue()


ADR = "docs/decisions/0072-one-invariant-one-enforcement-point.md"
MULTI_TIER_BODY = """\
Fixes #157

## What and why

Change.

## Evidence

Ran: the tests below.
Not run: nothing.

## Risk tier

- [x] T0 docs only
- [x] T3 frozen path
"""
ADR_FILE = {"filename": ADR, "status": "added"}


class RejectedBodies(unittest.TestCase):
    def test_two_checked_tiers_fail(self) -> None:
        code, out = run(MULTI_TIER_BODY)
        self.assertEqual(code, 1)
        self.assertIn("check exactly one risk tier", out)

    def test_an_adr_line_naming_the_readme_fails(self) -> None:
        code, out = run(body("T2", adr="docs/decisions/README.md"), files=[], base_adr=True)
        self.assertEqual(code, 1)
        self.assertIn("a T2 or T3 pull request needs an ADR line", out)
    def test_t2_without_an_adr_line_fails(self) -> None:
        code, out = run(body("T2"))
        self.assertEqual(code, 1)
        self.assertIn("a T2 or T3 pull request needs an ADR line", out)

    def test_t3_without_an_owner_approval_line_fails(self) -> None:
        code, out = run(body("T3", adr=ADR), files=[ADR_FILE])
        self.assertEqual(code, 1)
        self.assertIn(
            "a T3 pull request needs an owner approval line written by a human", out
        )
        # The rule is not satisfiable by the PR author: a bot that writes the line
        # is authorising its own merge, which is what ADR 0070 was written to stop.
        self.assertIn("a bot may not write it", out)
        self.assertIn("0070-review-gate-t3-seats.md", out)

    def test_an_adr_missing_from_base_and_the_pull_request_fails(self) -> None:
        code, out = run(
            body("T2", adr="docs/decisions/9999-missing.md"),
            files=[],
            base_adr=False,
        )
        self.assertEqual(code, 1)
        self.assertIn(
            "the ADR file is not on the base branch and not in this pull request", out
        )


class LookupFailures(unittest.TestCase):
    def test_a_failed_base_lookup_is_not_a_missing_adr(self) -> None:
        pull = {"user": {"login": "dev"}, "body": body("T2", adr=ADR), "changed_files": 0}

        def fake_api(path: str):
            if path == "/pulls/1":
                return pull
            raise RuntimeError("GitHub API 500 " + path)

        with mock.patch.object(pr_lint, "api", side_effect=fake_api), mock.patch.object(
            pr_lint, "all_files", return_value=[]
        ), mock.patch.object(pr_lint, "PR", "1"), mock.patch.object(
            pr_lint, "TOKEN", "t"
        ), contextlib.redirect_stdout(io.StringIO()):
            with self.assertRaises(RuntimeError):
                pr_lint.main()


class AcceptedBodies(unittest.TestCase):
    def test_t2_with_an_adr_in_the_pull_request_passes(self) -> None:
        code, out = run(body("T2", adr=ADR), files=[ADR_FILE])
        self.assertEqual(code, 0, out)
        self.assertIn("pr-lint: PASS", out)

    def test_t2_with_an_adr_on_the_base_branch_passes(self) -> None:
        code, out = run(body("T2", adr=ADR), files=[], base_adr=True)
        self.assertEqual(code, 0, out)

    def test_t0_without_an_adr_line_passes(self) -> None:
        code, out = run(body("T0"))
        self.assertEqual(code, 0, out)

    def test_t3_with_an_adr_and_an_owner_approval_passes(self) -> None:
        code, out = run(
            body(
                "T3",
                adr=ADR,
                owner="7409907673 at 2026-12-04T11:18:10Z",
            ),
            files=[ADR_FILE],
        )
        self.assertEqual(code, 0, out)


if __name__ == "__main__":
    unittest.main()
