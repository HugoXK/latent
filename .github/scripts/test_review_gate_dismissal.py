"""A dismissed review is dead at the head while the list still says APPROVED (#499).

Twelve seconds after `review_dismissed` the list can still answer `APPROVED`, so
these tests drive `main()` as the workflow does and read the check it publishes.
"""

from __future__ import annotations

import json
import os
import tempfile
import unittest
from unittest.mock import patch

import review_gate

HEAD = "c0d3b8cc030344de207c924495b4f077fba95fa7"
OLD = "7ec2ca0a" + "0" * 32
LIVE, DEAD, NO_VERDICT = 6212128166, 6211709466, 6211713957
BODY = (
    f"## Review — PASS\nVerdict: PASS at {HEAD}\n\nDiff review:\n"
    "- `.github/scripts/review_gate.py:401` — one read of the list.\n"
    "- `.github/scripts/test_review_gate_dismissal.py:60` — the replay.\n\n"
    "Ran: `python3 -m unittest test_review_gate_dismissal -v`\n\n"
    "Addressed:\n- the earlier block's split note."
)


def review(rid, state, *, at="2026-12-06T16:04:18Z", body=None, commit_id=HEAD):
    return {"id": rid, "state": state, "commit_id": commit_id, "submitted_at": at,
            "user": {"login": "HugoXK-bot"}, "body": BODY if body is None else body}


class FakeApi:
    """Models the check-run write closely enough for `verify_posted`: a write
    returns the row's `id`, and the next read of the head shows the row with the
    conclusion that write gave it (`#215`)."""

    def __init__(self, reviews, latest=None):
        self.reviews, self.latest, self.writes = reviews, latest, []
        self.posted = None

    def __call__(self, path, method="GET", data=None):
        if method != "GET" and path.startswith("/check-runs"):
            payload = dict(data or {})
            self.writes.append(payload)
            if method == "POST":
                self.posted = {
                    "id": 9,
                    "status": "completed",
                    "conclusion": payload.get("conclusion"),
                    "output": payload.get("output") or {},
                }
            else:
                base = dict(self.posted or self.latest or {"id": 9})
                base["status"] = "completed"
                base["output"] = payload.get("output") or {}
                self.posted = base
            return {"id": self.posted["id"]}
        if "/reviews" in path:
            return self.reviews
        if "/comments" in path or "/files" in path:
            return []
        if "/check-runs" in path:
            row = self.posted or self.latest
            return {"check_runs": [row] if row else []}
        if path.startswith("/pulls/"):
            return {"number": 488, "user": {"login": "HugoXK"}, "head": {"sha": HEAD},
                    "changed_files": 1}
        if path.startswith("/commits/"):
            return {"author": {"login": "HugoXK"}}
        raise AssertionError(path)


def run_main(reviews, event, latest=None):
    fake = FakeApi(reviews, latest)
    handle = tempfile.NamedTemporaryFile("w", suffix=".json", delete=False)
    with handle:
        json.dump(event, handle)
    env = {"GITHUB_EVENT_NAME": "pull_request_review", "GITHUB_EVENT_PATH": handle.name,
           "GITHUB_REPOSITORY": "HugoXK/latent", "GITHUB_TOKEN": "test"}
    with patch.dict(os.environ, env), patch.object(review_gate, "api", fake), patch.object(
        review_gate, "load_policy", return_value={"requiredPass": "HugoXK-bot"}
    ):
        review_gate.main()
    os.unlink(handle.name)
    return [str(write.get("conclusion", "")) for write in fake.writes], fake


def dismissal(rid=DEAD):
    return {"action": "dismissed", "pull_request": {"number": 488, "head": {"sha": HEAD}},
            "review": {"id": rid, "state": "dismissed"}}


class DismissalTests(unittest.TestCase):
    def test_a_dismissed_review_still_listed_as_approved_does_not_pass(self):
        writes, _ = run_main([review(DEAD, "APPROVED")], dismissal(), latest={
            "id": 1, "status": "completed", "conclusion": "success",
            "output": {"summary": "HugoXK-bot PASS at c0d3b8c"}})
        self.assertEqual(writes, ["failure"])

    def test_the_488_replay_fails_before_the_replacement_pass(self):
        writes, _ = run_main(
            [review(DEAD, "APPROVED"),
             review(NO_VERDICT, "COMMENTED", at="2026-12-06T16:05:22Z",
                    body=f"Superseded-by: {DEAD}, the verdict at {HEAD}")],
            dismissal())
        self.assertEqual(writes, ["failure"])

    def test_the_486_mixed_state_scores_only_the_live_approval(self):
        writes, _ = run_main(
            [review(6211648301, "DISMISSED"),
             review(6211711350, "CHANGES_REQUESTED", body="split it", commit_id=OLD),
             review(6211870437, "DISMISSED", body=""),
             review(LIVE, "APPROVED", at="2026-12-06T17:36:37Z")],
            dismissal(6211870437))
        self.assertEqual(writes, ["success"])

    def test_a_changed_object_set_rewrites_an_identical_row(self):
        block = [review(6211711350, "CHANGES_REQUESTED", body="split it")]
        first, fake = run_main(block, dismissal(6211870437))
        self.assertEqual(first, ["failure"])
        _, fake = run_main(block + [review(6211870437, "DISMISSED", body="")],
                           dismissal(6211870437), latest={
                               "id": 2, "status": "completed", "conclusion": "failure",
                               "output": {"summary": fake.writes[0]["output"]["summary"]}})
        self.assertTrue(fake.writes)


if __name__ == "__main__":
    unittest.main()
