"""Unit tests for the required-context reader (#351).

The live calls are replaced by a stub keyed on path. Every case feeds a real
answer shape: the classic protection object, the `/rules/branches/main` list, or
the 404 a non-admin token gets from the classic endpoint. `--apply` must refuse
without sending a write.
"""

from __future__ import annotations

import contextlib
import io
import unittest
from unittest import mock

import branch_protection

THREE = ["ci-ok", "pr-lint", "review-gate"]
FOUR = THREE + ["dependency-review"]
RULESET_ID = 28843014
FENCE = ["chief-merge-authorization"]


class ApiStub:
    """Answer GET from `by_path`, record every call, and fail on any write."""

    def __init__(self, by_path: dict[str, object] | None = None) -> None:
        self.by_path = by_path or {}
        self.calls: list[tuple[str, str, dict[str, object] | None]] = []

    def __call__(
        self, path: str, method: str = "GET", data: dict[str, object] | None = None
    ) -> object:
        self.calls.append((path, method, data))
        if method != "GET":
            return {}
        answer = self.by_path.get(path, {})
        if isinstance(answer, Exception):
            raise answer
        return answer

    @property
    def writes(self) -> list[tuple[str, str, dict[str, object] | None]]:
        return [call for call in self.calls if call[1] != "GET"]


def protection(*contexts: str) -> dict[str, object]:
    return {"required_status_checks": {"contexts": list(contexts), "strict": False}}


def rule(ruleset_id: int, contexts: list[str]) -> dict[str, object]:
    return {
        "type": "required_status_checks",
        "ruleset_id": ruleset_id,
        "parameters": {"required_status_checks": [{"context": c} for c in contexts]},
    }


def not_found(path: str) -> branch_protection.ApiError:
    return branch_protection.ApiError(404, path, '{"message":"Not Found"}')


def run(
    argv: list[str], by_path: dict[str, object] | None = None
) -> tuple[int, str, str]:
    stub = ApiStub(by_path)
    run.stub = stub  # type: ignore[attr-defined]
    out, err = io.StringIO(), io.StringIO()
    with mock.patch.object(branch_protection, "api", stub), contextlib.redirect_stdout(
        out
    ), contextlib.redirect_stderr(err):
        rc = branch_protection.main(argv)
    return rc, out.getvalue(), err.getvalue()


class CheckTests(unittest.TestCase):
    def test_the_live_shape_reads_both_sources_and_passes(self) -> None:
        rc, out, _ = run(
            ["--check"],
            {
                branch_protection.PROTECTION: protection(*FOUR),
                branch_protection.RULES: [rule(RULESET_ID, FENCE)],
            },
        )
        self.assertEqual(rc, 0)
        self.assertIn("classic branch protection: 4 required context(s)", out)
        self.assertIn(f"ruleset {RULESET_ID}: 1 required context(s)", out)
        self.assertIn("branch-protection: ok (5 contexts across 2 source(s))", out)

    def test_a_missing_context_fails_and_is_named(self) -> None:
        rc, out, _ = run(
            ["--check"],
            {
                branch_protection.PROTECTION: protection(*THREE),
                branch_protection.RULES: [],
            },
        )
        self.assertEqual(rc, 1)
        self.assertIn("missing required context: dependency-review", out)

    def test_contexts_are_read_from_checks_when_contexts_is_absent(self) -> None:
        payload = {
            "required_status_checks": {
                "checks": [{"app_id": 15368, "context": name} for name in FOUR]
            }
        }
        rc, out, _ = run(["--check"], {branch_protection.PROTECTION: payload})
        self.assertEqual(rc, 0)
        self.assertIn("branch-protection: ok (4 contexts across 1 source(s))", out)

    def test_an_unreadable_classic_source_is_reported_as_unreadable_not_absent(self) -> None:
        rc, out, _ = run(
            ["--check"],
            {
                branch_protection.PROTECTION: not_found(branch_protection.PROTECTION),
                branch_protection.RULES: [rule(RULESET_ID, FENCE)],
            },
        )
        self.assertEqual(rc, 2)
        self.assertIn("classic branch protection: unreadable", out)
        self.assertIn("when the token cannot read it", out)
        self.assertIn("re-run with a token that can read it", out)

    def test_an_unreadable_rules_source_is_reported_as_unreadable(self) -> None:
        rc, out, _ = run(
            ["--check"],
            {
                branch_protection.PROTECTION: protection(*FOUR),
                branch_protection.RULES: branch_protection.ApiError(500, "/rules", "x"),
            },
        )
        self.assertEqual(rc, 2)
        self.assertIn("rules that apply to main: unreadable", out)

    def test_a_rules_404_is_unreadable_rather_than_empty(self) -> None:
        """The false green: a 404 folded into `[]` printed ok from an unread source."""
        rc, out, _ = run(
            ["--check"],
            {
                branch_protection.PROTECTION: protection(*FOUR),
                branch_protection.RULES: branch_protection.ApiError(404, "/rules", "x"),
            },
        )
        self.assertEqual(rc, 2)
        self.assertIn("rules that apply to main: unreadable (HTTP 404)", out)
        self.assertNotIn("branch-protection: ok", out)

    def test_an_empty_but_readable_rules_answer_still_passes(self) -> None:
        """The other side of the same distinction: no rule, but we did read it."""
        rc, out, _ = run(
            ["--check"],
            {
                branch_protection.PROTECTION: protection(*FOUR),
                branch_protection.RULES: [],
            },
        )
        self.assertEqual(rc, 0)
        self.assertIn("branch-protection: ok (4 contexts across 1 source(s))", out)


class UnionTests(unittest.TestCase):
    def test_two_rulesets_are_unioned_with_the_classic_set(self) -> None:
        rc, out, _ = run(
            ["--check"],
            {
                branch_protection.PROTECTION: protection("ci-ok", "pr-lint"),
                branch_protection.RULES: [
                    rule(1, ["review-gate"]),
                    rule(2, ["dependency-review"]),
                ],
            },
        )
        self.assertEqual(rc, 0)
        self.assertIn("branch-protection: ok (4 contexts across 3 source(s))", out)

    def test_a_ruleset_covering_everything_passes_with_an_empty_classic_set(self) -> None:
        rc, out, _ = run(
            ["--check"],
            {
                branch_protection.PROTECTION: protection(),
                branch_protection.RULES: [rule(RULESET_ID, FOUR)],
            },
        )
        self.assertEqual(rc, 0)
        self.assertIn("classic branch protection: 0 required context(s)", out)

    def test_ruleset_reads_ignores_other_rule_types(self) -> None:
        rules = [
            {"type": "deletion", "ruleset_id": 1},
            rule(2, FENCE),
            {"type": "non_fast_forward", "ruleset_id": 3},
        ]
        self.assertEqual(branch_protection.ruleset_reads(rules), [(2, FENCE)])


class ApplyTests(unittest.TestCase):
    def test_apply_on_a_readable_classic_set_refuses_without_a_write(self) -> None:
        rc, _, err = run(
            ["--apply"],
            {
                branch_protection.PROTECTION: protection(*FOUR),
                branch_protection.RULES: [rule(RULESET_ID, FENCE)],
            },
        )
        self.assertEqual(rc, 3)
        self.assertEqual(run.stub.writes, [])
        self.assertIn("does not write it", err)
        self.assertIn(f"ruleset {RULESET_ID}", err)

    def test_apply_names_an_unreadable_source_instead_of_guessing(self) -> None:
        rc, _, err = run(
            ["--apply"],
            {
                branch_protection.PROTECTION: not_found(branch_protection.PROTECTION),
                branch_protection.RULES: [],
            },
        )
        self.assertEqual(rc, 3)
        self.assertEqual(run.stub.writes, [])
        self.assertIn("unreadable", err)


if __name__ == "__main__":
    unittest.main()
