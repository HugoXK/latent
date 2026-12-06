"""Validate a pull request body and its changelog obligation.

The body is read through the GitHub API; no pull request code is executed. The
rules mirror the repository's PULL_REQUEST_TEMPLATE.md and stay deliberately
small: a linked issue (or an explicit no-issue line), one risk tier, an evidence
block, and a changelog fragment when code or a schema changes.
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
REPO = os.environ["GITHUB_REPOSITORY"]
TOKEN = os.environ.get("GITHUB_TOKEN") or os.environ.get("GH_TOKEN") or ""
PR = os.environ.get("PR", "")
SKIP_AUTHORS = {"dependabot[bot]", "github-actions[bot]"}
LINK_RE = re.compile(r"(?im)^\s*(?:Fixes|Part of|Refs)\s+#\d+\b")
NO_ISSUE_RE = re.compile(r"(?im)^\s*(?:No-issue|Investigates)\s*:")
TIER_RE = re.compile(r"(?m)^\s*-\s*\[[xX]\]\s*(T[0-3])\b")
ADR_LINE_RE = re.compile(
    r"(?im)^\s*-\s*ADR:\s*(docs/decisions/\d{4}-[A-Za-z0-9._-]+\.md)\s*$"
)
OWNER_APPROVAL_RE = re.compile(
    r"(?im)^\s*-\s*Owner approval:\s*(\d+)\s+at\s+(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z)\s*$"
)
CODE_PREFIXES = ("packages/", "apps/", "data/schemas/")
CHANGELOG_RE = re.compile(r"^changelog\.d/[^/]+\.(added|changed|deprecated|removed|fixed|security)\.md$")


class NotFound(RuntimeError):
    """The API answered 404; the object is absent, which is an answer.

    Every other HTTP status is a failure of the check, not a verdict, and is left
    to propagate so a rate limit cannot read as a missing ADR.
    """


def api(path: str) -> Any:
    if not TOKEN:
        raise RuntimeError("GITHUB_TOKEN is required")
    request = urllib.request.Request(
        f"{API}/repos/{REPO}{path}",
        headers={
            "Authorization": f"Bearer {TOKEN}",
            "Accept": "application/vnd.github+json",
            "X-GitHub-Api-Version": "2022-11-28",
            "User-Agent": "latent-pr-lint",
        },
    )
    try:
        with urllib.request.urlopen(request, timeout=30) as response:
            return json.loads(response.read().decode())
    except urllib.error.HTTPError as exc:
        body = exc.read().decode(errors="replace")[:300]
        message = f"GitHub API {exc.code} {path}: {body}"
        if exc.code == 404:
            raise NotFound(message) from exc
        raise RuntimeError(message) from exc


def all_files(number: int, expected: int) -> list[dict[str, Any]]:
    files: list[dict[str, Any]] = []
    page = 1
    while len(files) < expected and page <= 30:
        batch = api(f"/pulls/{number}/files?per_page=100&page={page}")
        if not batch:
            break
        files.extend(batch)
        page += 1
    return files


def exists_on_base(path: str, base: str) -> bool:
    """True when the file exists at the pull request's base commit.

    The ADR may be added by this pull request or already exist on the base; a
    path in neither is a dangling reference, which is the case A1 rejects. A 404
    is an answer, not an error, so only the request failure is caught.
    """
    try:
        api(f"/contents/{path}?ref={base}")
        return True
    except NotFound:
        return False


def main() -> None:
    if not PR:
        print("pr-lint: no pull request number")
        sys.exit(1)
    number = int(PR)
    pull = api(f"/pulls/{number}")
    author = str(pull.get("user", {}).get("login", ""))
    if author in SKIP_AUTHORS:
        print(f"pr-lint: skipped for {author}")
        return

    body = str(pull.get("body") or "")
    errors: list[str] = []

    if not LINK_RE.search(body) and not NO_ISSUE_RE.search(body):
        errors.append(
            'add "Fixes #N", "Part of #N", "Refs #N", "No-issue:" or "Investigates:"'
        )
    tiers = TIER_RE.findall(body)
    tier_match = tiers[0] if tiers else None
    if len(set(tiers)) != 1:
        errors.append("check exactly one risk tier (T0–T3)")
    if "Ran:" not in body or "Not run:" not in body:
        errors.append("include the evidence block with both 'Ran:' and 'Not run:'")
    for heading in ("## What and why", "## Evidence", "## Risk tier"):
        if heading.lower() not in body.lower():
            errors.append(f"add the '{heading}' section")

    files = all_files(number, int(pull.get("changed_files") or 0))
    changed_code = any(
        str(file.get("filename", "")).startswith(CODE_PREFIXES) for file in files
    )
    has_fragment = any(
        file.get("status") == "added" and CHANGELOG_RE.match(str(file.get("filename", "")))
        for file in files
    )
    if changed_code and not has_fragment and "Changelog-not-needed:" not in body:
        errors.append(
            "a code or schema change needs a changelog.d fragment or 'Changelog-not-needed:'"
        )

    tier = tier_match if len(set(tiers)) == 1 else None
    adr_match = ADR_LINE_RE.search(body)
    if tier in ("T2", "T3"):
        if adr_match is None:
            errors.append("a T2 or T3 pull request needs an ADR line")
        else:
            adr_path = adr_match.group(1)
            in_pull = any(file.get("filename") == adr_path for file in files)
            if not in_pull and not exists_on_base(
                adr_path, str(pull.get("base", {}).get("sha", ""))
            ):
                errors.append(
                    "the ADR file is not on the base branch and not in this pull request"
                )
    if tier == "T3" and OWNER_APPROVAL_RE.search(body) is None:
        errors.append("a T3 pull request needs an owner approval line")

    if errors:
        print("pr-lint: FAIL")
        for error in errors:
            print(f" - {error}")
        sys.exit(1)
    print("pr-lint: PASS")


if __name__ == "__main__":
    main()
