"""Hardening tests for the `codeql-required` gate (#360).

A transient checks-API error used to turn the gate red on the first 5xx. It is
now retried at most `MAX_LOOKUP_ATTEMPTS` times inside the existing `max_wait`
budget, and an exhausted retry still fails closed with the `lookup failed`
prefix and the attempt count. `AppPinTests` keep #271 item 4: only the
`github-advanced-security` app slug may satisfy the gate, and a missing app is
not trusted either.
"""

from __future__ import annotations

import unittest

import codeql_required as gate

HEAD = "a" * 40


def completed(
    conclusion: str = "success",
    app: str | None = "github-advanced-security",
) -> dict[str, object]:
    run: dict[str, object] = {
        "name": "CodeQL",
        "status": "completed",
        "conclusion": conclusion,
    }
    if app is not None:
        run["app"] = {"slug": app}
    return run


class FakeTime:
    def __init__(self) -> None:
        self.now = 0.0

    def clock(self) -> float:
        return self.now

    def sleep(self, seconds: float) -> None:
        self.now += seconds


def decide(fetch, max_wait: float = 600.0, interval: float = 20.0):
    fake = FakeTime()
    ok, reason = gate.decide(
        "pull_request",
        {"pull_request": {"head": {"sha": HEAD}}},
        fetch,
        clock=fake.clock,
        sleep=fake.sleep,
        max_wait=max_wait,
        interval=interval,
    )
    return ok, reason, fake


class RetryTests(unittest.TestCase):
    def test_one_transient_error_is_retried_inside_one_interval(self) -> None:
        calls: list[str] = []

        def fetch(sha: str) -> list[dict[str, object]]:
            calls.append(sha)
            if len(calls) == 1:
                raise RuntimeError("502 Bad Gateway")
            return [completed()]

        ok, reason, fake = decide(fetch)
        self.assertTrue(ok, reason)
        self.assertEqual(len(calls), 2)
        self.assertEqual(fake.now, 20.0)

    def test_three_failures_fail_closed_with_the_count(self) -> None:
        calls: list[str] = []

        def fetch(sha: str) -> list[dict[str, object]]:
            calls.append(sha)
            raise RuntimeError("502 Bad Gateway")

        ok, reason, fake = decide(fetch)
        self.assertFalse(ok)
        self.assertEqual(len(calls), 3)
        self.assertIn("lookup failed", reason)
        self.assertIn("3", reason)
        self.assertEqual(fake.now, 40.0)

    def test_the_budget_stops_the_retries(self) -> None:
        calls: list[str] = []

        def fetch(sha: str) -> list[dict[str, object]]:
            calls.append(sha)
            raise RuntimeError("502 Bad Gateway")

        ok, reason, _ = decide(fetch, max_wait=10.0, interval=20.0)
        self.assertFalse(ok)
        self.assertEqual(len(calls), 2)
        self.assertIn("lookup failed", reason)

    def test_success_does_not_sleep(self) -> None:
        calls: list[str] = []

        def fetch(sha: str) -> list[dict[str, object]]:
            calls.append(sha)
            return [completed()]

        ok, reason, fake = decide(fetch)
        self.assertTrue(ok, reason)
        self.assertEqual(len(calls), 1)
        self.assertEqual(fake.now, 0.0)


class AppPinTests(unittest.TestCase):
    """#271 item 4: only `github-advanced-security` may satisfy the gate."""

    def test_a_foreign_app_is_ignored_and_fails_closed(self) -> None:
        ok, reason, _ = decide(
            lambda sha: [completed(app="some-other-app")], max_wait=0.0
        )
        self.assertFalse(ok)
        self.assertIn("no completed CodeQL check-run", reason)

    def test_a_run_without_an_app_is_not_trusted(self) -> None:
        ok, reason, _ = decide(lambda sha: [completed(app=None)], max_wait=0.0)
        self.assertFalse(ok)
        self.assertIn("no completed CodeQL check-run", reason)

    def test_the_pinned_app_with_success_passes(self) -> None:
        ok, reason, _ = decide(lambda sha: [completed()], max_wait=0.0)
        self.assertTrue(ok, reason)

    def test_the_pinned_app_with_failure_fails(self) -> None:
        ok, reason, _ = decide(
            lambda sha: [completed(conclusion="failure")], max_wait=0.0
        )
        self.assertFalse(ok)
        self.assertIn("concluded failure", reason)


if __name__ == "__main__":
    unittest.main()
