#!/usr/bin/env python3
"""Require a successful `CodeQL` check-run for the pull request head.

`codeql.yml` is a separate workflow, so its result cannot appear in `needs:`.
Reading the workflow run's `conclusion` is not enough: on #269 the `codeql` job
and the run were `success` while the `CodeQL` check-run on the head sha was
`failure` (two new high-severity alerts). This gate therefore reads the check-run
GitHub attaches to the head sha, polls up to ten minutes, and fails closed when
the check-run is absent or did not conclude `success`.

Non pull-request events return 0 with a reason: the analysis is about the PR head.
"""

from __future__ import annotations

import argparse
import json
import os
import sys
import time
import urllib.error
import urllib.request

API = os.environ.get("GITHUB_API_URL", "https://api.github.com").rstrip("/")
CHECK_NAME = "CodeQL"
MAX_WAIT_SECONDS = 600.0
POLL_SECONDS = 20.0


def sha_for_event(event: object) -> str | None:
    """Return the head sha of a pull_request event, or None."""
    if not isinstance(event, dict):
        return None
    pull_request = event.get("pull_request")
    if not isinstance(pull_request, dict):
        return None
    head = pull_request.get("head")
    if not isinstance(head, dict):
        return None
    sha = head.get("sha")
    return str(sha) if sha else None


def analysis_for(check_runs: object) -> str | None:
    """Return the conclusion of the last completed `CodeQL` check-run, else None."""
    if not isinstance(check_runs, list):
        return None
    for run in reversed(check_runs):
        if not isinstance(run, dict):
            continue
        if run.get("name") != CHECK_NAME:
            continue
        if run.get("status") != "completed":
            continue
        conclusion = run.get("conclusion")
        if conclusion:
            return str(conclusion)
    return None


def decide(
    event_name: str,
    event: object,
    fetch: "callable",
    clock: "callable" = time.monotonic,
    sleep: "callable" = time.sleep,
    max_wait: float = MAX_WAIT_SECONDS,
    interval: float = POLL_SECONDS,
) -> tuple[bool, str]:
    """Return (ok, reason) for one event; `fetch(sha)` returns the check-runs."""
    if event_name != "pull_request":
        return True, f"not a pull request ({event_name or 'unknown event'}); nothing to check"

    sha = sha_for_event(event)
    if not sha:
        return False, "pull request event has no head sha"

    deadline = clock() + max_wait
    while True:
        try:
            check_runs = fetch(sha)
        except Exception as exc:  # fail closed on any lookup error
            return False, f"CodeQL check-run lookup failed for {sha}: {exc}"

        conclusion = analysis_for(check_runs)
        if conclusion is not None:
            if conclusion == "success":
                return True, f"CodeQL succeeded for {sha}"
            return False, f"the CodeQL analysis for {sha} concluded {conclusion}"

        remaining = deadline - clock()
        if remaining <= 0:
            return False, f"no completed CodeQL check-run for {sha} within {max_wait:g}s"
        sleep(min(interval, remaining))


def http_check_runs(repo: str, sha: str, token: str) -> list[dict[str, object]]:
    """Fetch the check-runs for one commit from the GitHub API."""
    if not token:
        raise RuntimeError("GITHUB_TOKEN is required to read check-runs")
    url = f"{API}/repos/{repo}/commits/{sha}/check-runs?filter=all&per_page=100"
    request = urllib.request.Request(
        url,
        headers={
            "Authorization": f"Bearer {token}",
            "Accept": "application/vnd.github+json",
            "X-GitHub-Api-Version": "2022-11-28",
            "User-Agent": "latent-codeql-required",
        },
    )
    try:
        with urllib.request.urlopen(request, timeout=30) as response:
            payload = json.loads(response.read().decode())
    except urllib.error.HTTPError as exc:
        body = exc.read().decode(errors="replace")[:200]
        raise RuntimeError(f"GitHub API {exc.code}: {body}") from exc
    runs = payload.get("check_runs") if isinstance(payload, dict) else None
    return runs if isinstance(runs, list) else []


def read_event(path: str) -> object:
    if not path or not os.path.exists(path):
        return {}
    with open(path, encoding="utf-8") as fh:
        return json.load(fh)


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--repo", default=os.environ.get("GITHUB_REPOSITORY", ""))
    parser.add_argument("--sha", default="")
    parser.add_argument("--event-name", default=os.environ.get("GITHUB_EVENT_NAME", ""))
    parser.add_argument("--event-path", default=os.environ.get("GITHUB_EVENT_PATH", ""))
    parser.add_argument("--max-wait", type=float, default=MAX_WAIT_SECONDS)
    args = parser.parse_args(argv)

    repo = args.repo
    token = os.environ.get("GITHUB_TOKEN") or os.environ.get("GH_TOKEN") or ""
    event = read_event(args.event_path)
    event_name = args.event_name

    # Fixture runs pass `--sha` directly; they are judged as a pull request head.
    sha = args.sha or None
    if sha:
        event_name = "pull_request"
        event = {"pull_request": {"head": {"sha": sha}}}
    if not repo:
        print("codeql-required: GITHUB_REPOSITORY is not set")
        return 1
    if not token:
        print("codeql-required: GITHUB_TOKEN is required")
        return 1

    ok, reason = decide(
        event_name,
        event,
        lambda head_sha: http_check_runs(repo, head_sha, token),
        max_wait=args.max_wait,
    )
    print(f"codeql-required: {reason}")
    return 0 if ok else 1


if __name__ == "__main__":
    sys.exit(main())
