"""Validate a pull request body and its changelog obligation.

The body is read through the GitHub API; no pull request code is executed. The
rules mirror the repository's PULL_REQUEST_TEMPLATE.md and stay deliberately
small: a linked issue (or an explicit no-issue line), one risk tier, an evidence
block, and a changelog fragment when code or a schema changes.

A sprint-sized pull request may carry up to four cards; its body names them with
`Bundle: #a, #b`. `Bundle:` links, `Fixes` closes: the bundle line is a fourth
way to satisfy the linked-issue rule and it closes nothing by itself.
"""

from __future__ import annotations

import base64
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
BUNDLE_LINE_RE = re.compile(r"(?im)^\s*Bundle\s*:(?P<rest>[^\n]*)$")
BUNDLE_ITEM_RE = re.compile(r"^#\d+$")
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

TIER_ORDER = {"T0": 0, "T1": 1, "T2": 2, "T3": 3}

# `#651`: `docs/code-standards.md` §6 computes the tier "from the diff and the
# touched paths, never from a label", but this check only read the body's
# checkbox, so `#639` merged declaring T0 with a change in
# `apps/server/src/auth.ts`.
#
# The table may only **raise** a declared tier: it never lowers one, and it never
# decides a requirement by itself — the T2/T3 rows below still read one `tier`
# value. It lists only paths that the standards name explicitly: `Auth` leads the
# T3 row, `Ledger` is in the T2 row, and `data/schemas/` is "schema with a
# migration". The other frozen paths (the gate engine, the verifiers, the
# promotion rule) are deliberately absent: `docs/architecture.md` does not name
# their files, so keying them here would be a guess that goes red on legitimate
# diffs. A path that ends in `/` is a prefix; anything else must match exactly.
PATH_TIERS: tuple[tuple[str, str], ...] = (
    ("apps/server/src/auth.ts", "T3"),
    ("packages/core/src/ledger.ts", "T2"),
    ("data/schemas/", "T2"),
)


def tier_from_paths(files: list[dict[str, Any]]) -> tuple[str, str] | None:
    """The highest tier the touched paths imply, with the path that implies it."""
    best: tuple[str, str] | None = None
    for file in files:
        name = str(file.get("filename", ""))
        for path, tier in PATH_TIERS:
            matched = name.startswith(path) if path.endswith("/") else name == path
            if matched and (best is None or TIER_ORDER[tier] > TIER_ORDER[best[0]]):
                best = (tier, path)
    return best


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


def bundle_error(body: str) -> str | None:
    """Every `Bundle:` line lists two to four distinct `#N`, comma separated.

    `Bundle:` links the cards a pull request carries; it closes nothing, so the
    closing keyword stays `Fixes` (#478). A malformed line is reported as its own
    error instead of passing as a linked issue, and every bundle line is checked:
    validating only the first one let a second line carry any number of cards
    past the 2-4 cap (#485).
    """
    items: list[str] = []
    for match in BUNDLE_LINE_RE.finditer(body):
        parts = [part.strip() for part in match.group("rest").split(",")]
        if not 2 <= len(parts) <= 4:
            return 'a "Bundle:" line links 2-4 issues, separated by commas'
        if any(BUNDLE_ITEM_RE.match(part) is None for part in parts):
            return 'a "Bundle:" line wants "#N" entries, like "Bundle: #12, #13"'
        items.extend(parts)
    if len(set(items)) != len(items):
        return 'a "Bundle:" line repeats an issue'
    if len(items) > 4:
        return 'a "Bundle:" line links 2-4 issues, separated by commas'
    return None


def link_error(body: str) -> str | None:
    """The linked-issue rule: `Fixes`/`Part of`/`Refs`, a bundle line, or no-issue.

    Returns the message to report, or None when the body is acceptable.
    """
    problem = bundle_error(body)
    if problem is not None:
        return problem
    if LINK_RE.search(body) or NO_ISSUE_RE.search(body) or BUNDLE_LINE_RE.search(body):
        return None
    return (
        'add "Fixes #N", "Part of #N", "Refs #N", "Bundle: #N, #N", '
        '"No-issue:" or "Investigates:"'
    )



OWNER_APPROVAL_MISSING = "a T3 pull request needs an owner approval line written by the owner, not by a bot; a bot-written line is not a signature (docs/decisions/0070-review-gate-t3-seats.md)"
SHA_TOKEN_RE = re.compile(r"\b[0-9a-f]{7,40}\b")
BOT_LOGIN_RE = re.compile(r"(?:\[bot\]|-bot)$")
POLICY_PATH = ".github/agent/review-policy.json"


def owner_logins(base: str) -> list[str]:
    """The accounts that may write an owner approval, read from the base branch.

    `writers` in the policy is the list of logins allowed to sign; the bot seats in
    it are reviewers, and an approval written by a reviewer of the change it signs
    is not a second seat (#552 review). The policy is read at the base commit for
    the same reason the gate reads it there: a pull request must not be able to
    widen its own gate.
    """
    try:
        document = api(f"/contents/{POLICY_PATH}?ref={base}")
    except NotFound:
        return []
    encoded = str(document.get("content") or "").replace("\n", "")
    try:
        policy = json.loads(base64.b64decode(encoded).decode())
    except (ValueError, TypeError):
        return []
    writers = policy.get("writers") or []
    return [str(login) for login in writers if not BOT_LOGIN_RE.search(str(login))]


def owner_approval_error(body: str, head_sha: str, base: str) -> str | None:
    """The `- Owner approval:` line must name the head sha, not just have a shape (#552).

    The line carries a comment id, so the comment is one request away and the
    binding is checkable: the text that grants the approval has to name the commit
    it was given for. Checking only the shape let a comment written for an older
    head keep a T3 green after a new commit -- the case `AGENTS.md` ("a new commit
    voids it") and ADR 0080 forbid, and the one `#545` shipped with.

    The comment also has to be written by an owner. Reading only its text left the
    author's own comment as a valid signature: whoever opens the pull request can
    write "approved at <head sha>" on their own branch and quote the id (#552
    review).

    An empty `head_sha` means the API payload carried no head to bind to. That is
    the shape-only case, and the caller cannot manufacture it: `/pulls/{n}` always
    returns `head.sha`.
    """
    match = OWNER_APPROVAL_RE.search(body)
    if match is None:
        return OWNER_APPROVAL_MISSING
    if not head_sha:
        return None
    comment_id = match.group(1)
    try:
        comment = api(f"/issues/comments/{comment_id}")
    except NotFound:
        return (
            f"the owner approval comment {comment_id} does not exist; "
            "quote the id of a comment that names the head sha"
        )
    author = str(comment.get("user", {}).get("login", ""))
    owners = owner_logins(base)
    if not owners:
        return (
            "no owner identity is available in "
            f"{POLICY_PATH} on the base branch; an approval cannot be verified"
        )
    if author not in owners:
        return (
            f"the owner approval comment {comment_id} is written by {author or 'an unknown account'}, "
            f"not by the owner ({(', '.join(owners))}); a reviewer of the change cannot sign it"
        )
    # #560: the body is the comment's current text, so an edit after the approval
    # was given can make it name a head the owner never saw. The payload carries
    # both stamps; an edit is a fact, not a diff, so a whitespace change counts
    # and no body comparison is made.
    created_at = str(comment.get("created_at") or "")
    updated_at = str(comment.get("updated_at") or "")
    if created_at and updated_at and updated_at > created_at:
        return (
            f"the owner approval comment {comment_id} was edited at {updated_at} "
            f"after it was written at {created_at}; an edited comment cannot bind "
            "an approval"
        )
    text = str(comment.get("body") or "")
    if not any(
        head_sha == token or (len(head_sha) == 40 and head_sha.startswith(token))
        for token in SHA_TOKEN_RE.findall(text)
    ):
        return (
            f"the owner approval comment {comment_id} does not name the head sha "
            f"{head_sha}; a new commit voids the approval it gave (ADR 0080)"
        )
    return None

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

    link_problem = link_error(body)
    if link_problem is not None:
        errors.append(link_problem)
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
    implied = tier_from_paths(files)
    if tier is not None and implied is not None:
        required, path = implied
        if TIER_ORDER[required] > TIER_ORDER[tier]:
            errors.append(f"{path} needs {required} but the body declares {tier}")
            # Only raises: the rows below then owe what the higher tier owes.
            tier = required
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
    if tier == "T3":
        approval = owner_approval_error(
            body,
            str((pull.get("head") or {}).get("sha") or ""),
            str((pull.get("base") or {}).get("sha") or ""),
        )
        if approval is not None:
            errors.append(approval)

    if errors:
        print("pr-lint: FAIL")
        for error in errors:
            print(f" - {error}")
        sys.exit(1)
    print("pr-lint: PASS")


if __name__ == "__main__":
    main()
