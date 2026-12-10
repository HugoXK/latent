"""`#607`: a published-looking check must not be reported without a readback.

The gate used to return early when `filter=latest` already carried the conclusion
this run would publish. That is a statement about one check-run, not about what
the merge end accepts: `cbe934ae` had a latest SUCCESS in a COMPLETED/SUCCESS
suite and the merge endpoint still answered 405 `Required status check
"review-gate" is expected.` The readback adds two falsifiable conditions that the
check API can actually show:

  - a newer same-name run exists than the one `filter=latest` returned;
  - the latest run lives in a CANCELLED or TIMED_OUT suite.

It does not call the merge endpoint (a probe that succeeded would merge), and it
does not claim it can detect a head like `cbe934ae` that looks identical through
the check API. The PR states that limit rather than hiding it.
"""

from __future__ import annotations

import io
import unittest
from contextlib import redirect_stdout
from unittest.mock import patch

import review_gate

HEAD = "a" * 40


def pull() -> dict:
    return {"number": 7, "head": {"sha": HEAD}}


def run(
    run_id: int,
    started: str,
    conclusion: str = "success",
    suite_id: int = 5,
) -> dict:
    return {
        "id": run_id,
        "conclusion": conclusion,
        "started_at": started,
        "completed_at": started,
        "check_suite": {"id": suite_id},
    }


class ReadbackTests(unittest.TestCase):
    def readback(self, runs: list[dict], suites: dict[int, str], current_id: int):
        calls = []

        def fake_api(path: str, method: str = "GET", data=None):
            calls.append((path, method))
            if "check-runs" in path and "filter=all" in path:
                return {"check_runs": runs}
            if path.startswith("/check-suites/"):
                suite_id = int(path.rsplit("/", 1)[1])
                return {"id": suite_id, "conclusion": suites[suite_id]}
            raise AssertionError(f"unexpected path: {path}")

        current = {"id": current_id, "status": "completed", "conclusion": "success"}
        with patch.object(review_gate, "api", fake_api):
            return review_gate.readback_conflict(HEAD, current), calls

    def test_a_cancelled_suite_is_a_conflict(self) -> None:
        conflict, _ = self.readback(
            [run(99, "2026-12-08T14:05:28Z")], {5: "cancelled"}, 99
        )
        self.assertIsNotNone(conflict)
        self.assertIn("check-run 99", conflict)
        self.assertIn("CANCELLED suite 5", conflict)

    def test_a_timed_out_suite_is_a_conflict(self) -> None:
        conflict, _ = self.readback(
            [run(99, "2026-12-08T14:05:28Z")], {5: "timed_out"}, 99
        )
        self.assertIsNotNone(conflict)
        self.assertIn("TIMED_OUT suite 5", conflict)

    def test_a_newer_run_than_filter_latest_is_a_conflict(self) -> None:
        conflict, _ = self.readback(
            [
                run(99, "2026-12-08T14:05:28Z"),
                run(100, "2026-12-08T14:06:28Z", conclusion="failure"),
            ],
            {5: "success"},
            99,
        )
        self.assertIsNotNone(conflict)
        self.assertIn("run 99", conflict)
        self.assertIn("run 100", conflict)

    def test_a_healthy_suite_is_not_a_conflict(self) -> None:
        conflict, calls = self.readback(
            [run(99, "2026-12-08T14:05:28Z")], {5: "success"}, 99
        )
        self.assertIsNone(conflict)
        self.assertEqual(
            calls,
            [
                (
                    f"/commits/{HEAD}/check-runs?check_name=review-gate"
                    "&filter=all&per_page=100",
                    "GET",
                ),
                ("/check-suites/5", "GET"),
            ],
        )

    def test_an_empty_all_list_is_a_conflict(self) -> None:
        conflict, _ = self.readback([], {}, 99)
        self.assertIsNotNone(conflict)
        self.assertIn("no review-gate run", conflict)


class PublishTests(unittest.TestCase):
    def test_a_conflict_fails_the_run_without_repainting(self) -> None:
        calls = []

        def fake_api(path: str, method: str = "GET", data=None):
            calls.append((path, method))
            return {}

        current = {
            "id": 99,
            "status": "completed",
            "conclusion": "success",
            "updated_at": "2026-12-08T14:05:28Z",
            "output": {"summary": "PASS at aaaaaaa"},
        }
        out = io.StringIO()
        with patch.object(review_gate, "latest_check", return_value=current):
            with patch.object(
                review_gate,
                "readback_conflict",
                return_value="check-run 99 lives in CANCELLED suite 5",
            ):
                with patch.object(review_gate, "api", fake_api):
                    with redirect_stdout(out):
                        with self.assertRaises(SystemExit) as raised:
                            review_gate.publish_check(
                                pull(), True, "PASS at aaaaaaa", readback=True
                            )
        self.assertEqual(raised.exception.code, 1)
        self.assertIn("check-run 99 lives in CANCELLED suite 5", out.getvalue())
        writes = [call for call in calls if call[1] in ("POST", "PATCH")]
        self.assertEqual(writes, [], "a conflict must not repaint the check")

    def test_a_healthy_readback_keeps_the_early_return(self) -> None:
        calls = []

        current = {
            "id": 99,
            "status": "completed",
            "conclusion": "success",
            "updated_at": "2026-12-08T14:05:28Z",
            "output": {"summary": "PASS at aaaaaaa"},
        }
        out = io.StringIO()
        with patch.object(review_gate, "latest_check", return_value=current):
            with patch.object(review_gate, "readback_conflict", return_value=None):
                with patch.object(
                    review_gate, "api", lambda *a, **k: calls.append(a) or {}
                ):
                    with redirect_stdout(out):
                        review_gate.publish_check(
                            pull(), True, "PASS at aaaaaaa", readback=True
                        )
        self.assertEqual(calls, [])
        self.assertIn(f"already success at {HEAD}", out.getvalue())

    def test_two_calls_in_one_process_write_once(self) -> None:
        """`#607` AC5: a dispatch loop must not repaint the same head forever."""
        writes = []

        def fake_api(path: str, method: str = "GET", data=None):
            if method in ("POST", "PATCH"):
                writes.append((path, method))
                return {"id": 100}
            return {}

        # The first call patches the existing run; the second sees that run and
        # must early-return without another write.
        current = {
            "id": 99,
            "status": "completed",
            "conclusion": "success",
            "updated_at": "2026-12-09T00:00:00Z",
            "output": {"summary": "an older verdict"},
        }
        first = io.StringIO()
        with patch.object(review_gate, "latest_check", return_value=current):
            with patch.object(review_gate, "readback_conflict", return_value=None):
                with patch.object(review_gate, "api", fake_api):
                    with redirect_stdout(first):
                        review_gate.publish_check(
                            pull(), True, "PASS at aaaaaaa", readback=True
                        )
        published = {
            "id": 99,
            "status": "completed",
            "conclusion": "success",
            "updated_at": "2026-12-09T00:00:01Z",
            "output": {"summary": "PASS at aaaaaaa"},
        }
        second = io.StringIO()
        with patch.object(review_gate, "latest_check", return_value=published):
            with patch.object(review_gate, "readback_conflict", return_value=None):
                with patch.object(review_gate, "api", fake_api):
                    with redirect_stdout(second):
                        review_gate.publish_check(
                            pull(), True, "PASS at aaaaaaa", readback=True
                        )
        self.assertEqual(writes, [("/check-runs/99", "PATCH")])
        self.assertIn("already success", second.getvalue())


if __name__ == "__main__":
    unittest.main()
