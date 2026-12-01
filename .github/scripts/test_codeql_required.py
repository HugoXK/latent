"""Unit tests for the `codeql-required` decision module (#271).

The check-run, not the workflow run, is the signal: on #269 the run and its job
were `success` while the `CodeQL` check-run on the unmerged head
`69da486ab` was `failure`; the merged head `8866291c` was `success`. Absent and
API-error paths must fail closed; only the newest run counts, and only a
completed `success` passes.
"""

from __future__ import annotations

import unittest

import codeql_required as gate

HEAD = "a" * 40


def run(
    name: str,
    conclusion: str,
    status: str = "completed",
    run_id: int | None = None,
    app: str | None = "github-advanced-security",
) -> dict[str, object]:
    check: dict[str, object] = {"name": name, "status": status, "conclusion": conclusion}
    if run_id is not None:
        check["id"] = run_id
    if app is not None:
        check["app"] = {"slug": app}
    return check


class FakeTime:
    def __init__(self) -> None:
        self.now = 0.0

    def clock(self) -> float:
        return self.now

    def sleep(self, seconds: float) -> None:
        self.now += seconds


def decide(check_runs, event_name="pull_request", event=None, max_wait=600.0):
    if event is None:
        event = {"pull_request": {"head": {"sha": HEAD}}}
    if isinstance(check_runs, list):
        fetch = lambda sha: check_runs  # noqa: E731
    else:
        fetch = check_runs
    fake = FakeTime()
    return gate.decide(
        event_name,
        event,
        fetch,
        clock=fake.clock,
        sleep=fake.sleep,
        max_wait=max_wait,
        interval=20.0,
    )


class DecideTests(unittest.TestCase):
    def test_a_successful_codeql_check_run_passes(self) -> None:
        ok, reason = decide([run("CodeQL", "success")])
        self.assertTrue(ok, reason)

    def test_a_failed_codeql_check_run_fails(self) -> None:
        ok, reason = decide([run("CodeQL", "failure")])
        self.assertFalse(ok)
        self.assertIn("concluded failure", reason)

    def test_a_missing_check_run_then_success_passes(self) -> None:
        calls = []

        def fetch(sha: str):
            calls.append(sha)
            if len(calls) == 1:
                return []
            return [run("CodeQL", "success")]

        fake = FakeTime()
        ok, reason = gate.decide(
            "pull_request",
            {"pull_request": {"head": {"sha": HEAD}}},
            fetch,
            clock=fake.clock,
            sleep=fake.sleep,
            max_wait=600.0,
            interval=20.0,
        )
        self.assertTrue(ok, reason)
        self.assertEqual(len(calls), 2)
        self.assertEqual(fake.now, 20.0)

    def test_an_absent_check_run_fails_at_the_deadline(self) -> None:
        ok, reason = decide([], max_wait=40.0)
        self.assertFalse(ok)
        self.assertIn("no completed CodeQL", reason)

    def test_a_lookup_error_fails_closed(self) -> None:
        def fetch(sha: str):
            raise RuntimeError("boom")

        fake = FakeTime()
        ok, reason = gate.decide(
            "pull_request",
            {"pull_request": {"head": {"sha": HEAD}}},
            fetch,
            clock=fake.clock,
            sleep=fake.sleep,
        )
        self.assertFalse(ok)
        self.assertIn("lookup failed", reason)

    def test_a_non_pull_request_event_passes_with_a_reason(self) -> None:
        ok, reason = decide(None, event_name="push", event={})
        self.assertTrue(ok)
        self.assertIn("not a pull request", reason)

    def test_a_newer_in_progress_run_overrides_an_older_success(self) -> None:
        # The same commit re-analysed: id 2 is the newest attempt and is still
        # running, so the completed success at id 1 is not the current verdict.
        runs = [
            run("CodeQL", "success", run_id=1),
            run("CodeQL", "", status="in_progress", run_id=2),
        ]
        fake = FakeTime()
        ok, reason = gate.decide(
            "pull_request",
            {"pull_request": {"head": {"sha": HEAD}}},
            lambda sha: runs,
            clock=fake.clock,
            sleep=fake.sleep,
            max_wait=40.0,
            interval=20.0,
        )
        self.assertFalse(ok, reason)
        self.assertIn("no completed CodeQL", reason)
        self.assertGreaterEqual(fake.now, 40.0)

    def test_a_check_run_that_has_not_completed_is_not_the_signal(self) -> None:
        ok, reason = decide([run("CodeQL", "", status="in_progress")], max_wait=20.0)
        self.assertFalse(ok)
        self.assertIn("no completed CodeQL", reason)

    def test_a_run_from_another_app_is_not_the_signal(self) -> None:
        # Only the GitHub Advanced Security app may speak for CodeQL; a same-named
        # run posted by another app must not pass the gate.
        ok, reason = decide(
            [run("CodeQL", "success", app="github-actions")], max_wait=40.0
        )
        self.assertFalse(ok, reason)
        self.assertIn("no completed CodeQL", reason)

    def test_a_run_without_an_app_is_not_the_signal(self) -> None:
        ok, reason = decide([run("CodeQL", "success", app=None)], max_wait=40.0)
        self.assertFalse(ok, reason)
        self.assertIn("no completed CodeQL", reason)

    def test_a_differently_named_check_run_is_ignored(self) -> None:
        ok, reason = decide([run("codeql", "success")], max_wait=20.0)
        self.assertFalse(ok)
        self.assertIn("no completed CodeQL", reason)


if __name__ == "__main__":
    unittest.main()
