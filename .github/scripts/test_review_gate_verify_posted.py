"""`#631`: `verify_posted` must re-read until it sees the row it wrote.

`#616` posted `review-gate` and was red 0s later because `filter=latest` still
returned the previous run: `verify_posted` read the head once and compared
conclusions. The fix re-reads, bounded, keyed on the id the write returned.

New file rather than a case in `test_review_gate.py` on purpose: `gate-tests.sh`
runs the *base* copy of an existing test file, so a case added to an old file
would never execute in CI (`#631` AC0).
"""

from __future__ import annotations

import io
import unittest
from contextlib import redirect_stdout
from unittest.mock import patch

import review_gate

HEAD = "b" * 40
WRITTEN_ID = 148376076134
STALE_ID = 148255936291


def run(head=HEAD, conclusion="success", response=None):
    """Call `verify_posted`, returning (exit_code, captured stdout, sleeps)."""
    sleeps: list[float] = []
    out = io.StringIO()
    code = 0
    # `create=True` because the unmodified tip has no `time` import: the red run
    # must fail on the re-read, not on the mock refusing to stand in for a
    # missing attribute.
    with patch.object(review_gate, "time", create=True) as clock:
        clock.sleep.side_effect = sleeps.append
        try:
            with redirect_stdout(out):
                review_gate.verify_posted(
                    head, conclusion, response if response is not None else {"id": WRITTEN_ID}
                )
        except SystemExit as exit_:
            code = int(exit_.code or 0)
    return code, out.getvalue(), sleeps


class VerifyPostedReadbackTest(unittest.TestCase):
    def test_reads_again_until_the_written_run_is_the_latest(self) -> None:
        """`#616`'s shape: the old failure is visible twice, then the new success."""
        stale = {"id": STALE_ID, "conclusion": "failure", "updated_at": "2026-12-09T11:20:26Z"}
        fresh = {"id": WRITTEN_ID, "conclusion": "success", "updated_at": "2026-12-09T14:30:05Z"}
        seen = [stale, stale, fresh]
        calls = {"n": 0}

        def counting(_head):
            calls["n"] += 1
            return seen[min(calls["n"], len(seen)) - 1]

        with patch.object(review_gate, "latest_check", counting):
            code, out, sleeps = run()

        self.assertEqual(code, 0, out)
        self.assertNotIn("::error", out)
        # Every stale read costs one more read: 2 stale + 1 fresh.
        self.assertEqual(calls["n"], 3)
        self.assertEqual(len(sleeps), 2, "one wait between each re-read, none after the last")

    def test_a_run_that_never_appears_fails_closed_with_the_ids(self) -> None:
        stale = {"id": STALE_ID, "conclusion": "failure", "updated_at": "2026-12-09T11:20:26Z"}
        latest = []
        calls = {"n": 0}

        def counting(_head):
            calls["n"] += 1
            latest.append(stale)
            return stale

        with patch.object(review_gate, "latest_check", counting):
            code, out, sleeps = run()

        self.assertEqual(code, 1, out)
        self.assertIn("::error title=review-gate::", out)
        self.assertIn(HEAD, out)
        self.assertIn(str(WRITTEN_ID), out, "the error names what was written")
        self.assertIn(str(STALE_ID), out, "and what was actually read")
        self.assertIn(str(calls["n"]), out, "and how many attempts were made")
        self.assertEqual(len(sleeps), calls["n"] - 1, "no wait after the last attempt")

    def test_a_write_without_an_id_still_fails_immediately(self) -> None:
        """`#215`: the reason no polling happens when there is nothing to poll for."""
        calls = {"n": 0}

        def counting(_head):
            calls["n"] += 1
            return {"id": WRITTEN_ID, "conclusion": "success"}

        with patch.object(review_gate, "latest_check", counting):
            code, out, sleeps = run(response={})

        self.assertEqual(code, 1, out)
        self.assertEqual(calls["n"], 0, "no read at all")
        self.assertEqual(sleeps, [])
        self.assertIn("returned no check id", out)

    def test_the_rerun_does_not_write_twice(self) -> None:
        """AC3: polling must not re-POST. `verify_posted` has no write path."""
        stale = {"id": STALE_ID, "conclusion": "failure"}
        fresh = {"id": WRITTEN_ID, "conclusion": "success"}
        seen = [stale, fresh]
        calls = {"n": 0}

        def counting(_head):
            calls["n"] += 1
            return seen[min(calls["n"], len(seen)) - 1]

        with patch.object(review_gate, "latest_check", counting):
            code, out, _sleeps = run()

        self.assertEqual(code, 0, out)
        self.assertEqual(calls["n"], 2)


if __name__ == "__main__":
    unittest.main()
