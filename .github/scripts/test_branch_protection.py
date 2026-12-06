"""Unit tests for the required-context helper (#351).

The live call is replaced by a stub: a check is a set comparison, and an
`--apply` must send one PATCH whose `contexts` is the union, with nothing else
in the body.
"""

from __future__ import annotations

import contextlib
import io
import unittest
from unittest import mock

import branch_protection

THREE = ["ci-ok", "pr-lint", "review-gate"]
FOUR = THREE + ["dependency-review"]


class ApiStub:
    """Answer GET with `payload` and record every call, so a PATCH is visible."""

    def __init__(self, payload: dict[str, object]) -> None:
        self.payload = payload
        self.calls: list[tuple[str, str, dict[str, object] | None]] = []

    def __call__(
        self, path: str, method: str = "GET", data: dict[str, object] | None = None
    ) -> object:
        self.calls.append((path, method, data))
        if method == "GET":
            return self.payload
        return {}

    @property
    def patches(self) -> list[tuple[str, str, dict[str, object] | None]]:
        return [call for call in self.calls if call[1] == "PATCH"]


def run(argv: list[str], payload: dict[str, object]) -> tuple[int, str]:
    stub = ApiStub(payload)
    out = io.StringIO()
    with mock.patch.object(branch_protection, "api", stub), contextlib.redirect_stdout(out):
        rc = branch_protection.main(argv)
    run.stub = stub  # type: ignore[attr-defined]
    return rc, out.getvalue()


class CheckTests(unittest.TestCase):
    def test_a_missing_context_fails_and_is_named(self) -> None:
        rc, out = run(["--check"], {"contexts": THREE})
        self.assertEqual(rc, 1)
        self.assertIn("missing required context: dependency-review", out)

    def test_all_contexts_present_passes(self) -> None:
        rc, out = run(["--check"], {"contexts": FOUR})
        self.assertEqual(rc, 0)
        self.assertIn("branch-protection: ok (4 contexts)", out)

    def test_contexts_are_read_from_checks_when_contexts_is_absent(self) -> None:
        payload = {"checks": [{"app_id": 15368, "context": name} for name in FOUR]}
        rc, out = run(["--check"], payload)
        self.assertEqual(rc, 0)
        self.assertIn("branch-protection: ok (4 contexts)", out)


class ApplyTests(unittest.TestCase):
    def test_a_complete_set_sends_no_patch(self) -> None:
        rc, out = run(["--apply"], {"strict": False, "contexts": FOUR})
        self.assertEqual(rc, 0)
        self.assertIn("nothing to apply", out)
        self.assertEqual(run.stub.patches, [])

    def test_a_missing_context_sends_one_patch_with_the_union(self) -> None:
        rc, out = run(["--apply"], {"strict": False, "contexts": THREE})
        self.assertEqual(rc, 0)
        self.assertIn("added required context: dependency-review", out)
        self.assertEqual(len(run.stub.patches), 1)
        path, method, data = run.stub.patches[0]
        self.assertEqual(method, "PATCH")
        self.assertEqual(path, branch_protection.PROTECTION)
        self.assertEqual(data, {"strict": False, "contexts": FOUR})

    def test_an_app_bound_set_patches_checks_and_keeps_the_app(self) -> None:
        payload = {
            "strict": False,
            "contexts": THREE,
            "checks": [{"app_id": 15368, "context": name} for name in THREE],
        }
        rc, _ = run(["--apply"], payload)
        self.assertEqual(rc, 0)
        _, _, data = run.stub.patches[0]
        self.assertEqual(
            data,
            {
                "strict": False,
                "checks": [{"app_id": 15368, "context": name} for name in FOUR],
            },
        )

    def test_a_mixed_app_set_falls_back_to_plain_contexts(self) -> None:
        payload = {
            "strict": False,
            "contexts": THREE,
            "checks": [
                {"app_id": 15368, "context": "ci-ok"},
                {"app_id": 42, "context": "pr-lint"},
                {"app_id": 15368, "context": "review-gate"},
            ],
        }
        run(["--apply"], payload)
        _, _, data = run.stub.patches[0]
        self.assertEqual(data, {"strict": False, "contexts": FOUR})

    def test_an_unrelated_context_is_kept(self) -> None:
        rc, _ = run(["--apply"], {"strict": True, "contexts": THREE + ["other"]})
        self.assertEqual(rc, 0)
        _, _, data = run.stub.patches[0]
        self.assertEqual(
            data, {"strict": True, "contexts": THREE + ["other", "dependency-review"]}
        )

    def test_no_other_protection_field_is_patched(self) -> None:
        run(["--apply"], {"strict": True, "contexts": THREE})
        _, _, data = run.stub.patches[0]
        self.assertEqual(set(data or {}), {"strict", "contexts"})


class UsageTests(unittest.TestCase):
    def test_no_arguments_is_usage(self) -> None:
        self.assertEqual(branch_protection.main([]), 2)


if __name__ == "__main__":
    unittest.main()
