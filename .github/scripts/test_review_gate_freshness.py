"""`#215`: a run that posts nothing must fail, and a stale schedule must be red."""

from __future__ import annotations

import io
import sys
import unittest
from contextlib import redirect_stdout
from datetime import datetime, timedelta, timezone
from unittest.mock import patch

import review_gate
import review_gate_freshness

HEAD = "a" * 40


def pull() -> dict[str, object]:
    return {"number": 7, "head": {"sha": HEAD}}


class PublishVisibilityTests(unittest.TestCase):
    def run_publish(self, check, ok: bool, detail: str):
        calls = []

        def fake_api(path, method="GET", data=None):
            calls.append((path, method, data))
            return {"id": 5}

        out = io.StringIO()
        with patch.object(review_gate, "latest_check", return_value=check):
            with patch.object(review_gate, "api", fake_api):
                with redirect_stdout(out):
                    review_gate.publish_check(pull(), ok, detail)
        return out.getvalue(), calls

    def test_a_post_that_leaves_no_check_fails_the_run(self) -> None:
        out = io.StringIO()
        with self.assertRaises(SystemExit) as raised:
            with patch.object(review_gate, "latest_check", return_value=None):
                with patch.object(review_gate, "api", lambda *a, **k: {"id": 5}):
                    with redirect_stdout(out):
                        review_gate.publish_check(pull(), True, "PASS at aaaaaaa")
        self.assertEqual(raised.exception.code, 1)
        self.assertIn(f"no check posted for {HEAD}", out.getvalue())
        self.assertIn("expected success", out.getvalue())

    def test_a_post_with_the_wrong_conclusion_fails_the_run(self) -> None:
        posted = {"id": 5, "conclusion": "failure", "updated_at": "2026-01-01T00:00:00Z"}
        with self.assertRaises(SystemExit) as raised:
            with patch.object(review_gate, "latest_check", return_value=posted):
                with patch.object(review_gate, "api", lambda *a, **k: {"id": 5}):
                    with redirect_stdout(io.StringIO()):
                        review_gate.publish_check(pull(), True, "PASS at aaaaaaa")
        self.assertEqual(raised.exception.code, 1)

    def test_an_existing_matching_check_names_sha_and_id(self) -> None:
        current = {
            "id": 99,
            "status": "completed",
            "conclusion": "success",
            "updated_at": "2026-12-01T10:00:00Z",
            "output": {"summary": "PASS at aaaaaaa"},
        }
        out, calls = self.run_publish(current, True, "PASS at aaaaaaa")
        self.assertEqual(calls, [], "a matching check is not repainted")
        self.assertIn(f"already success at {HEAD}", out)
        self.assertIn("check id 99", out)
        self.assertIn("2026-12-01T10:00:00Z", out)

    def test_a_posted_check_prints_the_id_it_posted(self) -> None:
        posted = {"id": 5, "conclusion": "success", "updated_at": "2026-12-01T10:00:00Z"}
        out, calls = self.run_publish(posted, True, "PASS at aaaaaaa")
        self.assertTrue(any(method == "POST" for _, method, _ in calls))
        self.assertIn(f"posted success at {HEAD}", out)
        self.assertIn("check id 5", out)


class FreshnessTests(unittest.TestCase):
    def run_main(self, run):
        out = io.StringIO()
        with patch.object(review_gate_freshness, "newest_scheduled_success", return_value=run):
            with redirect_stdout(out):
                code = review_gate_freshness.main()
        return code, out.getvalue()

    def test_a_six_hour_old_schedule_is_stale(self) -> None:
        created = (datetime.now(timezone.utc) - timedelta(hours=6, minutes=37)).strftime(
            "%Y-%m-%dT%H:%M:%SZ"
        )
        code, out = self.run_main({"id": 4242, "created_at": created})
        self.assertEqual(code, 1)
        self.assertIn("review-gate freshness: stale", out)
        self.assertIn("4242", out)

    def test_a_recent_schedule_is_ok(self) -> None:
        created = (datetime.now(timezone.utc) - timedelta(minutes=7)).strftime(
            "%Y-%m-%dT%H:%M:%SZ"
        )
        code, out = self.run_main({"id": 5151, "created_at": created})
        self.assertEqual(code, 0)
        self.assertIn("review-gate freshness: ok", out)

    def test_no_recorded_schedule_is_stale(self) -> None:
        code, out = self.run_main(None)
        self.assertEqual(code, 1)
        self.assertIn("no successful schedule run", out)


if __name__ == "__main__":
    unittest.main()
