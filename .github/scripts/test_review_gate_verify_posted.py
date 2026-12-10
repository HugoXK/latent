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


def run(head=HEAD, conclusion="success", response=None, all_rows=None, previous_id=None):
    """Call `verify_posted`, returning (exit_code, captured stdout, sleeps).

    `all_rows` is the second read shape: the all-runs list (`#631`). The list
    read only runs when the newest row is not this write, so a test that wants
    to model a concurrent dispatch states the rows explicitly.
    """
    sleeps: list[float] = []
    out = io.StringIO()
    code = 0
    # `create=True` because the unmodified tip has no `time` import and no
    # `posted_checks` helper: the red run must fail on the re-read, not on the
    # mock refusing to stand in for a missing attribute (review `6274409624`).
    with patch.object(review_gate, "time", create=True) as clock, patch.object(
        review_gate,
        "posted_checks",
        create=True,
        return_value=[] if all_rows is None else all_rows,
    ):
        clock.sleep.side_effect = sleeps.append
        try:
            with redirect_stdout(out):
                review_gate.verify_posted(
                    head,
                    conclusion,
                    response if response is not None else {"id": WRITTEN_ID},
                    previous_id=previous_id,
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


    def test_a_concurrent_dispatch_newer_than_this_one_does_not_fail_the_older(self) -> None:
        """`#631`: two dispatches for one head both wrote `success`.

        `filter=latest` returns the dispatch that wrote second, so the first
        dispatch's id is not the newest row's id. It is still in the all-runs
        list, and the head is green — exiting 1 would be a false red.
        """
        other = {"id": 222, "conclusion": "success", "updated_at": "2026-12-10T04:00:00Z"}
        ours = {"id": WRITTEN_ID, "conclusion": "success", "updated_at": "2026-12-10T03:59:59Z"}

        with patch.object(review_gate, "latest_check", return_value=other):
            code, out, sleeps = run(all_rows=[other, ours])

        self.assertEqual(code, 0, out)
        self.assertIn(str(WRITTEN_ID), out, "the accepted row is this dispatch's")
        self.assertEqual(sleeps, [], "one read of each shape is enough")

    def test_a_stale_success_with_a_foreign_id_still_fails_closed(self) -> None:
        """The id binding the readback keeps: a same-conclusion row is not enough.

        Without this case, deleting `posted.get("id") in expected` leaves the
        suite green — the predicate would accept any older `success` for the
        head, including one this dispatch did not write.
        """
        foreign = {"id": STALE_ID, "conclusion": "success", "updated_at": "2026-12-09T11:20:26Z"}

        with patch.object(review_gate, "latest_check", return_value=foreign):
            code, out, sleeps = run(all_rows=[foreign])

        self.assertEqual(code, 1, out)
        self.assertIn("::error title=review-gate::", out)
        self.assertIn(str(WRITTEN_ID), out, "the error names what was written")
        self.assertIn(str(STALE_ID), out, "and the foreign row it refused")
        self.assertEqual(len(sleeps), review_gate.VERIFY_READBACK_ATTEMPTS - 1)

    def test_the_error_names_a_previous_id_when_a_patch_was_matched(self) -> None:
        """Finding 5: the predicate consults `previous_id`, so the log must show it."""
        stale = {"id": STALE_ID, "conclusion": "failure"}

        with patch.object(review_gate, "latest_check", return_value=stale):
            code, out, _sleeps = run(previous_id=99)

        self.assertEqual(code, 1, out)
        self.assertIn("previous id 99", out)


if __name__ == "__main__":
    unittest.main()
