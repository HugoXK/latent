"""`#632`: the `gate-tests` job must resolve a base sha on `workflow_dispatch`.

`ci.yml:169` passed `github.event.pull_request.base.sha || github.event.before`.
Neither exists on a dispatch, so `BASE_SHA` arrived empty and `gate-tests.sh:10`
exited with `1: base sha or ref required`. The same head was green under
`pull_request`, so what was red was the trigger, not the code.

Two traps this pins, both structural rather than a substring the fix could
satisfy by accident:

- a step-level `env: BASE_SHA: …` would shadow what a resolve step writes to
  `$GITHUB_ENV`, so the run step must not carry one;
- a fallback like `|| main` inside the script or the workflow would silently
  weaken the base-test-first guarantee, so the resolve step must fail closed.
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


def job_block(text: str, name: str) -> str:
    """The YAML lines of one job, up to the next job at the same indent."""
    match = re.search(rf"^  {re.escape(name)}:\s*$", text, re.M)
    if match is None:
        raise AssertionError(f"no job named {name!r} in ci.yml")
    rest = text[match.end():]
    following = JOB_START.search(rest)
    return rest[: following.start()] if following else rest


class GateTestsJobTest(unittest.TestCase):
    def setUp(self) -> None:
        with open(CI_YML, encoding="utf-8") as handle:
            self.text = handle.read()
        self.job = job_block(self.text, "gate-tests")
        self.steps = self.job.split("      - ")

    def test_a_step_resolves_the_base_into_the_environment(self) -> None:
        resolves = [
            step
            for step in self.steps
            if "GITHUB_ENV" in step and re.search(r"BASE_SHA=", step)
        ]
        self.assertTrue(
            resolves,
            "no step writes BASE_SHA to $GITHUB_ENV; a dispatch has no base sha",
        )
        step = resolves[0]
        self.assertIn("github.event.pull_request.base.sha", step)
        self.assertIn("github.event.before", step)
        self.assertIn("merge-base", step, "the last resort for a dispatch head")
        # The prefix alone also appears on the dispatch-input branch, so a
        # last-resort `|| main` fallback would leave the documented line as dead
        # code and every assertion above green (#667).
        self.assertNotRegex(
            step,
            r"\$\{resolved:-|\|\|\s*main",
            "a default value or `|| main` makes the fail-closed branch unreachable",
        )
        self.assertRegex(
            step,
            re.escape(
                'echo "::error title=ci::gate-tests could not resolve a base sha '
                "(event=${EVENT_NAME}, head=$(git rev-parse HEAD)); "
                'tried: ${tried[*]:-nothing}"'
            )
            + r"\s*\n\s+exit 1",
            "the last resort must print the documented line and then fail closed",
        )

    def test_the_test_step_reads_the_resolved_value_not_a_step_env(self) -> None:
        run_steps = [
            step for step in self.steps if "gate-tests.sh" in step and "run:" in step
        ]
        self.assertTrue(run_steps, "no step runs gate-tests.sh")
        step = run_steps[0]
        self.assertIn("$BASE_SHA", step)
        self.assertNotRegex(
            step,
            r"env:\s*\n\s*BASE_SHA:",
            "a step-level BASE_SHA would shadow $GITHUB_ENV and reproduce the bug",
        )

    def test_the_dispatch_input_is_declared(self) -> None:
        self.assertRegex(
            self.text,
            r"workflow_dispatch:\s*\n(?:.*\n)*?\s+base:\s*\n",
            "a dispatch needs an optional `base` input to name one by hand",
        )

    def test_the_script_still_refuses_an_empty_base(self) -> None:
        path = os.path.join(os.path.dirname(__file__), "gate-tests.sh")
        with open(path, encoding="utf-8") as handle:
            script = handle.read()
        self.assertIn(
            'BASE="${1:?',
            script,
            "an empty argument must still be an error, not an implicit `main`",
        )


if __name__ == "__main__":
    unittest.main()
