"""`#667`: the base-sha resolve step must fail closed by shape, not by prefix.

`#632`'s fix added a last-resort `exit 1` to the `gate-tests` resolve step, and
`test_ci_gate_tests_base.py` pins it with the substring

    "::error title=ci::gate-tests could not resolve a base sha"

That prefix is shared with the dispatch-input refusal earlier in the same step, so
the base assertion cannot tell whether the last resort still exists:

- deleting the last-resort block leaves one occurrence, and the base test is green;
- inserting `resolved="${resolved:-main}"` above it makes `exit 1` dead code, and
  every test is green.

This module adds the two assertions that close those holes. It lives in its own
file on purpose: `test-integrity.sh` forbids editing a base gate test, and
`gate-tests.sh` runs a head-only test file precisely because it is absent at base
(`gate-tests.sh:57-63`), so a strengthening does not need a correction
registration or an ADR.
"""

from __future__ import annotations

import os
import re
import unittest

CI_YML = os.environ.get(
    "CI_YML_PATH",
    os.path.join(os.path.dirname(__file__), "..", "workflows", "ci.yml"),
)

JOB_START = re.compile(r"^  ([A-Za-z0-9_-]+):\s*$", re.M)

# The last-resort line in full, then the `exit 1` that makes it a refusal. The
# dispatch-input refusal carries its own text (`: input '…' is not a commit`), so
# this pattern cannot be satisfied by the earlier branch.
LAST_RESORT = re.compile(
    re.escape(
        'echo "::error title=ci::gate-tests could not resolve a base sha '
        "(event=${EVENT_NAME}, head=$(git rev-parse HEAD)); "
        'tried: ${tried[*]:-nothing}"'
    )
    + r"\s*\n\s+exit 1"
)

REINTRODUCIBLE_FALLBACK = re.compile(r"\$\{resolved:-|\|\|\s*main")


def job_block(text: str, name: str) -> str:
    """The YAML lines of one job, up to the next job at the same indent."""
    match = re.search(rf"^  {re.escape(name)}:\s*$", text, re.M)
    if match is None:
        raise AssertionError(f"no job named {name!r} in ci.yml")
    rest = text[match.end():]
    following = JOB_START.search(rest)
    return rest[: following.start()] if following else rest


class BaseShaResolveShapeTest(unittest.TestCase):
    def setUp(self) -> None:
        with open(CI_YML, encoding="utf-8") as handle:
            self.text = handle.read()
        self.job = job_block(self.text, "gate-tests")
        self.steps = self.job.split("      - ")

    def resolve_step(self) -> str:
        resolves = [
            step
            for step in self.steps
            if "GITHUB_ENV" in step and re.search(r"BASE_SHA=", step)
        ]
        self.assertTrue(
            resolves,
            "no step writes BASE_SHA to $GITHUB_ENV; a dispatch has no base sha",
        )
        return resolves[0]

    def test_the_resolve_step_carries_no_default_or_main_fallback(self) -> None:
        step = self.resolve_step()
        self.assertNotRegex(
            step,
            REINTRODUCIBLE_FALLBACK,
            "a default value or `|| main` makes the last-resort refusal "
            "unreachable while the message above it stays in place",
        )

    def test_the_last_resort_refuses_instead_of_returning_a_base(self) -> None:
        step = self.resolve_step()
        self.assertRegex(
            step,
            LAST_RESORT,
            "the last resort must print the documented line and then exit 1; "
            "an earlier branch printing the same prefix must not satisfy this",
        )


if __name__ == "__main__":
    unittest.main()
