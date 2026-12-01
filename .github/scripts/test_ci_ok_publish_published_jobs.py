"""The publisher's required set must include every gate job (#271).

`test-integrity.sh` freezes the base copy of `test_ci_ok_publish.py`, which pins a
three-job success set; `ci_ok_publish.ALL_REQUIRED_JOBS` is therefore the tuple the
publisher actually judges, and this file keeps it equal to `ci-ok.needs` in the
workflow. It is new on purpose: the frozen publisher test cannot be edited here.
"""

from __future__ import annotations

import os
import re
import unittest

import ci_ok_publish

CI_YML = os.environ.get("CI_YML_PATH") or os.path.join(
    os.path.dirname(__file__), "..", "workflows", "ci.yml"
)


class PublishedJobsTests(unittest.TestCase):
    def needs(self) -> set[str]:
        with open(CI_YML, encoding="utf-8") as fh:
            text = fh.read()
        block = re.search(r"^  ci-ok:\n(?:.*\n)*?    needs: \[([^\]]*)\]", text, re.M)
        self.assertIsNotNone(block, "ci-ok job has no needs: [...] line")
        return {item.strip() for item in block.group(1).split(",") if item.strip()}

    def test_the_publisher_requires_the_codeql_job(self) -> None:
        self.assertIn("codeql-required", ci_ok_publish.ALL_REQUIRED_JOBS)

    def test_the_published_set_equals_the_aggregate_needs(self) -> None:
        self.assertEqual(set(ci_ok_publish.ALL_REQUIRED_JOBS), self.needs())


if __name__ == "__main__":
    unittest.main()
