#!/usr/bin/env python3
"""`#215` AC4: a scheduled review-gate run that stopped happening is an error.

GitHub throttles an idle schedule, and a workflow that stops firing looks
exactly like a workflow with nothing to do. This reads the newest *successful*
`schedule` run of `review-gate.yml` and goes red when it is older than
`MAX_AGE_MINUTES` (or when there is no such run at all), so the silence has a
command that reports it.
"""

from __future__ import annotations

import os
import sys
from datetime import datetime, timezone

from review_gate import api

WORKFLOW = "review-gate.yml"
MAX_AGE_MINUTES = int(os.environ.get("MAX_AGE_MINUTES", "45"))


def newest_scheduled_success() -> dict[str, object] | None:
    runs = api(
        f"/actions/workflows/{WORKFLOW}/runs?event=schedule&status=success&per_page=1"
    )
    found = runs.get("workflow_runs") or []
    return found[0] if found else None


def main() -> int:
    run = newest_scheduled_success()
    if run is None:
        print(
            "review-gate freshness: stale — no successful schedule run of "
            f"{WORKFLOW} is recorded"
        )
        return 1
    created = str(run.get("created_at") or "")
    try:
        when = datetime.fromisoformat(created.replace("Z", "+00:00"))
    except ValueError:
        print(f"review-gate freshness: stale — unreadable run timestamp {created!r}")
        return 1
    age_minutes = int((datetime.now(timezone.utc) - when).total_seconds() // 60)
    if age_minutes > MAX_AGE_MINUTES:
        print(
            f"review-gate freshness: stale — newest successful schedule run "
            f"{run.get('id')} is {age_minutes}m old (limit {MAX_AGE_MINUTES}m, "
            f"created {created})"
        )
        return 1
    print(f"review-gate freshness: ok ({age_minutes}m ago, run {run.get('id')})")
    return 0


if __name__ == "__main__":
    sys.exit(main())
