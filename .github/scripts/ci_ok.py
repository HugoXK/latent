#!/usr/bin/env python3
"""Aggregate the required `ci` jobs from a fixed list.

`ci.yml` used to aggregate with `needs:` plus one `env:` line per job: removing a
job from both made the aggregate unaware of it, so a deleted gate stayed green.
This script names the set once. A missing, `skipped` or unsuccessful job is a
failure, which `ci-ok` publishes as the required context.

The workflow prefers the base branch's copy of this file and falls back to the
head copy only while the file is first introduced (it prints `bootstrap:`).
"""

from __future__ import annotations

import json
import os
import sys

REQUIRED_JOBS: tuple[str, ...] = ("spec", "node", "gate-tests", "codeql-required")


def evaluate(needs: object) -> tuple[bool, list[str]]:
    """Return (ok, problems) for the `needs` context of the `ci-ok` job."""
    if not isinstance(needs, dict):
        return False, ["NEEDS is not a JSON object"]
    if not needs:
        return False, ["NEEDS is an empty JSON object"]

    problems: list[str] = []
    for job in REQUIRED_JOBS:
        entry = needs.get(job)
        if entry is None:
            problems.append(f"missing from needs: {job}")
            continue
        result = entry.get("result") if isinstance(entry, dict) else None
        if result != "success":
            problems.append(f"required job did not succeed: {job} ({result or 'unknown'})")
    return not problems, problems


def main(argv: list[str] | None = None) -> int:
    raw = os.environ.get("NEEDS", "")
    try:
        needs = json.loads(raw)
    except json.JSONDecodeError:
        print("NEEDS is not valid JSON")
        return 1

    ok, problems = evaluate(needs)
    if not ok:
        for problem in problems:
            print(problem)
        return 1
    print(f"all required jobs succeeded: {', '.join(REQUIRED_JOBS)}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
