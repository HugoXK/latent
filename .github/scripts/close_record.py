"""Write the delivery record when a merge closes a card (#222).

GitHub closes a card itself when a merged pull request body carries a closing
keyword (`Fixes #n`), so a close can arrive before any delivery record exists.
This module runs after the merge (`pull_request: closed`, merged only) and posts
the four-line record — `Close:`, `Evidence:`, `Decided-by:`, `Approved-by:` — for
every issue the pull request closes.

The rule is fail-closed: the record is written only when a PASS verdict binds the
*merged head* and was written by the configured reviewer. Otherwise nothing is
posted and the card is labelled `record-pending`, because an automation that
invents an approval is worse than a card without a record.

`evaluate(facts)` is the pure entry point the tests exercise; `main()` reads the
GitHub event, resolves the verdict and performs the writes.
"""

from __future__ import annotations

import json
import os
import re
import sys
import urllib.error
import urllib.request
from typing import Any

API = os.environ.get("GITHUB_API_URL", "https://api.github.com").rstrip("/")
REPO = os.environ.get("GITHUB_REPOSITORY", "")
TOKEN = os.environ.get("GITHUB_TOKEN") or os.environ.get("GH_TOKEN") or ""
RECORD_PENDING_LABEL = "record-pending"
POLICY_PATH = os.path.join(
    os.path.dirname(os.path.abspath(__file__)), "..", "agent", "review-policy.json"
)

CLOSING_RE = re.compile(
    r"\b(?:close[sd]?|fix(?:e[sd])?|resolve[sd]?)\s*:?\s+#(\d+)",
    re.IGNORECASE,
)


def closing_issues(body: str) -> list[int]:
    """Every issue number a pull request body closes, de-duplicated and sorted."""
    return sorted({int(number) for number in CLOSING_RE.findall(body or "")})


def evaluate(facts: dict[str, Any]) -> dict[str, Any]:
    """Decide what to write for a closed pull request.

    Returns `{"action", "issues", "record", "reason"}` where action is `post`
    (write the four lines), `hold` (no record; label `record-pending`) or
    `ignore` (nothing to do).
    """
    if not facts.get("merged"):
        return {"action": "ignore", "issues": [], "record": None, "reason": "not merged"}
    issues = closing_issues(str(facts.get("pr_body") or ""))
    if not issues:
        return {
            "action": "ignore",
            "issues": [],
            "record": None,
            "reason": "no closing keyword in the pull request body",
        }

    merge_sha = str(facts.get("merge_sha") or "")
    reviewer = str(facts.get("required_reviewer") or "")
    verdict = facts.get("verdict") or {}
    if not merge_sha:
        return {
            "action": "hold",
            "issues": issues,
            "record": None,
            "reason": "merged without a merge SHA",
        }
    if not reviewer:
        return {
            "action": "hold",
            "issues": issues,
            "record": None,
            "reason": "no required reviewer configured",
        }
    if (
        verdict.get("state") != "approved"
        or str(verdict.get("sha") or "") != merge_sha
        or str(verdict.get("reviewer") or "") != reviewer
    ):
        return {
            "action": "hold",
            "issues": issues,
            "record": None,
            "reason": (
                "no PASS by "
                f"{reviewer} at the merged head {merge_sha[:7] or '?'}"
            ),
        }

    pr = facts.get("pr_number")
    record = "\n".join(
        [
            f"Close: delivered {merge_sha}",
            f"Evidence: #{pr} merged as {merge_sha}",
            f"Decided-by: {facts.get('merger') or 'unknown'}",
            f"Approved-by: {reviewer} (verdict {verdict.get('id')} at {merge_sha})",
        ]
    )
    return {"action": "post", "issues": issues, "record": record, "reason": "record written"}


def api(path: str, method: str = "GET", data: dict[str, Any] | None = None) -> Any:
    if not TOKEN:
        raise RuntimeError("GITHUB_TOKEN is required")
    request = urllib.request.Request(
        f"{API}/repos/{REPO}{path}",
        method=method,
        data=json.dumps(data).encode() if data is not None else None,
        headers={
            "Authorization": f"Bearer {TOKEN}",
            "Accept": "application/vnd.github+json",
            "X-GitHub-Api-Version": "2022-11-28",
            "Content-Type": "application/json",
            "User-Agent": "latent-close-record",
        },
    )
    try:
        with urllib.request.urlopen(request, timeout=30) as response:
            raw = response.read().decode()
            return json.loads(raw) if raw else {}
    except urllib.error.HTTPError as exc:
        body = exc.read().decode(errors="replace")[:300]
        raise RuntimeError(f"GitHub API {exc.code} {path}: {body}") from exc


def required_reviewer() -> str:
    try:
        with open(POLICY_PATH, encoding="utf-8") as handle:
            return str(json.load(handle).get("requiredPass") or "")
    except (FileNotFoundError, json.JSONDecodeError):
        return ""


def find_verdict(pr: int, merge_sha: str, reviewer: str) -> dict[str, Any] | None:
    """A PASS by `reviewer` at `merge_sha`: an APPROVED review or a verdict comment."""
    reviews = api(f"/pulls/{pr}/reviews?per_page=100")
    for review in reversed(reviews):
        if (
            str(review.get("state")) == "APPROVED"
            and str(review.get("commit_id") or "") == merge_sha
            and str((review.get("user") or {}).get("login") or "") == reviewer
        ):
            return {
                "state": "approved",
                "sha": merge_sha,
                "reviewer": reviewer,
                "id": review.get("id"),
            }
    comments = api(f"/issues/{pr}/comments?per_page=100")
    marker = f"verdict: pass at {merge_sha.lower()}"
    for comment in reversed(comments):
        body = str(comment.get("body") or "")
        if (
            marker in body.lower()
            and str((comment.get("user") or {}).get("login") or "") == reviewer
        ):
            return {
                "state": "approved",
                "sha": merge_sha,
                "reviewer": reviewer,
                "id": comment.get("id"),
            }
    return None


def ensure_label() -> None:
    try:
        api(
            "/labels",
            "POST",
            {
                "name": RECORD_PENDING_LABEL,
                "color": "ededed",
                "description": "Closed without a delivery record; a human must record it.",
            },
        )
    except RuntimeError:
        # 422 means it already exists; anything else will surface on the label call.
        pass


def main() -> None:
    event_path = os.environ.get("GITHUB_EVENT_PATH", "")
    if not REPO or not event_path:
        print("close-record: GITHUB_REPOSITORY and GITHUB_EVENT_PATH are required")
        sys.exit(1)
    with open(event_path, encoding="utf-8") as handle:
        event = json.load(handle)
    pull = event.get("pull_request") or {}
    merged = bool(pull.get("merged"))
    merge_sha = str(pull.get("merge_commit_sha") or "")
    reviewer = required_reviewer()
    verdict = (
        find_verdict(int(pull.get("number")), merge_sha, reviewer)
        if merged and merge_sha and reviewer
        else None
    )
    result = evaluate(
        {
            "pr_number": pull.get("number"),
            "pr_body": pull.get("body"),
            "merged": merged,
            "merge_sha": merge_sha,
            "merger": ((pull.get("merged_by") or {}).get("login")),
            "required_reviewer": reviewer,
            "verdict": verdict,
        }
    )
    print(f"close-record: {result['action']} — {result['reason']}")
    if result["action"] == "post":
        for issue in result["issues"]:
            api(f"/issues/{issue}/comments", "POST", {"body": result["record"]})
            print(f"close-record: recorded #{issue}")
    elif result["action"] == "hold":
        ensure_label()
        for issue in result["issues"]:
            api(
                f"/issues/{issue}/labels",
                "POST",
                {"labels": [RECORD_PENDING_LABEL]},
            )
            print(f"close-record: #{issue} marked {RECORD_PENDING_LABEL}")


if __name__ == "__main__":
    main()
