"""Unit tests for the fixed-list `ci-ok` aggregator (#271).

The five states the card names, plus the workflow-drift assertion: the set of
jobs in `ci-ok.needs` must equal `REQUIRED_JOBS`, so deleting a job from the
workflow turns this test red even if someone also deletes its `env:` line.
"""

from __future__ import annotations

import contextlib
import io
import json
import os
import re
import unittest
from unittest import mock

import ci_ok

CI_YML = os.environ.get("CI_YML_PATH") or os.path.join(
    os.path.dirname(__file__), "..", "workflows", "ci.yml"
)


def needs(**results: str) -> dict[str, dict[str, str]]:
    return {name: {"result": result} for name, result in results.items()}


ALL_SUCCESS = needs(
    spec="success", node="success", **{"gate-tests": "success", "codeql-required": "success"}
)


class EvaluateTests(unittest.TestCase):
    def test_every_required_job_succeeding_passes(self) -> None:
        ok, problems = ci_ok.evaluate(ALL_SUCCESS)
        self.assertTrue(ok, problems)
        self.assertEqual(problems, [])

    def test_a_failed_required_job_fails(self) -> None:
        payload = dict(ALL_SUCCESS)
        payload["codeql-required"] = {"result": "failure"}
        ok, problems = ci_ok.evaluate(payload)
        self.assertFalse(ok)
        self.assertIn(
            "required job did not succeed: codeql-required (failure)", problems
        )

    def test_a_job_missing_from_needs_fails(self) -> None:
        payload = dict(ALL_SUCCESS)
        del payload["codeql-required"]
        ok, problems = ci_ok.evaluate(payload)
        self.assertFalse(ok)
        self.assertIn("missing from needs: codeql-required", problems)

    def test_a_skipped_job_fails(self) -> None:
        payload = dict(ALL_SUCCESS)
        payload["gate-tests"] = {"result": "skipped"}
        ok, problems = ci_ok.evaluate(payload)
        self.assertFalse(ok)
        self.assertIn("required job did not succeed: gate-tests (skipped)", problems)

    def test_a_non_object_or_empty_needs_fails(self) -> None:
        for value in ("", [], {}, None):
            with self.subTest(value=value):
                ok, problems = ci_ok.evaluate(value)
                self.assertFalse(ok)
                self.assertTrue(problems)


class CliTests(unittest.TestCase):
    def run_main(self, raw: str) -> tuple[int, str]:
        out = io.StringIO()
        with mock.patch.dict(os.environ, {"NEEDS": raw}, clear=False):
            with contextlib.redirect_stdout(out):
                code = ci_ok.main()
        return code, out.getvalue()

    def test_the_cli_passes_the_full_success_set(self) -> None:
        code, out = self.run_main(json.dumps(ALL_SUCCESS))
        self.assertEqual(code, 0, out)

    def test_the_cli_fails_a_missing_job(self) -> None:
        payload = dict(ALL_SUCCESS)
        del payload["codeql-required"]
        code, out = self.run_main(json.dumps(payload))
        self.assertEqual(code, 1)
        self.assertIn("missing from needs: codeql-required", out)

    def test_the_cli_fails_invalid_json(self) -> None:
        code, out = self.run_main("{not json")
        self.assertEqual(code, 1)
        self.assertIn("not valid JSON", out)


class WorkflowDriftTests(unittest.TestCase):
    def test_ci_ok_needs_matches_the_required_jobs(self) -> None:
        with open(CI_YML, encoding="utf-8") as fh:
            text = fh.read()
        block = re.search(
            r"^  ci-ok:\n(?:.*\n)*?    needs: \[([^\]]*)\]", text, re.M
        )
        self.assertIsNotNone(block, "ci-ok job has no needs: [...] line")
        needed = {item.strip() for item in block.group(1).split(",") if item.strip()}
        self.assertEqual(needed, set(ci_ok.REQUIRED_JOBS))


if __name__ == "__main__":
    unittest.main()
