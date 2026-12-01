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
from typing import Any, Callable

# The verdict reader is review_gate's, not a second copy of it: a comment counts
# as a PASS only when the gate itself would read it as one (#225 review).
import review_gate

API = os.environ.get("GITHUB_API_URL", "https://api.github.com").rstrip("/")
REPO = os.environ.get("GITHUB_REPOSITORY", "")
TOKEN = os.environ.get("GITHUB_TOKEN") or os.environ.get("GH_TOKEN") or ""
RECORD_PENDING_LABEL = "record-pending"
POLICY_PATH = os.path.join(
    os.path.dirname(os.path.abspath(__file__)), "..", "agent", "review-policy.json"
)

CLOSING_LINE_RE = re.compile(
    r"^(?:close[sd]?|fix(?:e[sd])?|resolve[sd]?)\s*:?\s*(.+)$",
    re.IGNORECASE,
)
REFERENCE_RE = re.compile(r"#(\d+)")
# A fence is three or more backticks or tildes; Markdown renders both, and only a
# run of the same character that is at least as long closes it (#225 review B1).
FENCE_RE = re.compile(r"^(?P<indent>[ \t]*)(?P<marker>`{3,}|~{3,})(?P<info>.*)$")
INDENTED_CODE_RE = re.compile(r"^(?: {4,}|\t)")
LIST_PREFIX_RE = re.compile(r"^(?:[-*+][ \t]+|\d{1,9}[.)][ \t]+)")
BOLD_PREFIX_RE = re.compile(r"^(?:\*\*|__)")
# HTML block type 2 opens with `<!--`, at most three spaces in, and runs to the
# line that contains `-->`. Both lines are raw HTML, so neither is Markdown prose.
HTML_BLOCK_START_RE = re.compile(r"^ {0,3}<!--")
CLOSING_REFS_QUERY = """
query ($owner: String!, $name: String!, $number: Int!) {
  repository(owner: $owner, name: $name) {
    pullRequest(number: $number) {
      closingIssuesReferences(first: 50) { nodes { number } }
    }
  }
}
"""


def visible_lines(body: str):
    """Yield the lines GitHub renders as prose, in order.

    Two block constructs are stateful and they interact: fenced content is
    literal, and an HTML comment (outside a fence) hides its lines until `-->`.
    Stripping comments over the whole body first made a `<!--` *inside* a code
    block hide every closer after the fence, which is the opposite of what a
    browser shows (#225 review B4). So both states are tracked here, and a line
    that closes a comment hides its remainder: the HTML block ends on that line
    and the rest of it is not parsed as Markdown either. Inside a comment the
    comment state wins: a fence marker there is comment text and opens nothing,
    because the marker-first order let one masked ` ``` ` swallow the real closer
    after `-->` (#225 review B6). The close test is CommonMark's too: a closing run
    may be indented at most three spaces, so a four-space or tab-indented marker is
    content and leaves the fence open (#231's indent finding, same class here). The
    opener is bounded the same way, relative to the content column of the list item
    it sits in: `    ``` ` at the left edge is an indented code block, not a fence
    that can never close, and every later closer stays readable (#242).
    A line that opens an HTML block is raw HTML to the `-->`, so the whole line is
    hidden even when the comment closes on it: a closer written after `<!-- x -->`
    is not prose, while only an *unterminated* opener carries the state forward
    (#234, and #241's `<!-->`/`<!--->`, which close on their own line).
    """
    # `(character, run length, content column of the container it opened in)`.
    fence: tuple[str, int, int] | None = None
    in_comment = False
    # Content columns of the list items still open, innermost last. A fence may
    # sit up to three spaces past its container's column, so both bounds are
    # relative to it instead of the line start (#242).
    columns: list[int] = []
    for raw in (body or "").splitlines():
        if in_comment:
            if "-->" in raw:
                in_comment = False
            continue
        if fence is not None:
            stripped = raw.lstrip(" \t")
            if not stripped:
                # A blank line is fence content: it ends neither the item nor the
                # fence (ADR 0029 Decision 1).
                continue
            indent = len(raw[: len(raw) - len(stripped)].expandtabs(4))
            # The item that held the fence can still end *inside* the fence: a
            # non-blank line outdented past its content column ends the item, and
            # the fence it opened goes with it. Without this the fence branch's
            # `continue` skipped the container maintenance below forever, so an
            # unclosed item fence swallowed the rest of the body (#270). No item
            # marker is read here: fenced content is literal, so no new item opens.
            while columns and indent < columns[-1]:
                columns.pop()
            if fence[2] and (not columns or columns[-1] < fence[2]):
                # The container ended, so the fence ended with it. Fall through:
                # this line is prose in the enclosing context.
                fence = None
            else:
                marker = FENCE_RE.match(raw)
                if marker:
                    run = marker.group("marker")
                    # A tab is a four-space indent; measure the column after
                    # expandtabs so `\t~~~` counts as content, not as a close.
                    if (
                        run[0] == fence[0]
                        and len(run) >= fence[1]
                        and indent - fence[2] <= 3
                        and not marker.group("info").strip()
                    ):
                        fence = None
                continue
        # Track the enclosing list items before reading this line's own marker: a
        # non-blank line outdented past an item's content column ends that item,
        # and a fence opened inside one is bounded by its content column. Blank
        # lines end neither an item nor a fence.
        stripped = raw.lstrip(" \t")
        indent = len(raw[: len(raw) - len(stripped)].expandtabs(4))
        if stripped:
            while columns and indent < columns[-1]:
                columns.pop()
            prefix = LIST_PREFIX_RE.match(stripped)
            if prefix:
                columns.append(indent + len(prefix.group(0).expandtabs(4)))
        offset = columns[-1] if columns else 0
        marker = FENCE_RE.match(raw)
        # A fence opener is bounded like the closer: more than three spaces past
        # the content column is an indented code block, and opening it swallowed
        # every later closer (#242). An absolute `indent <= 3` would stop list
        # item fences from opening at all.
        if marker and indent - offset <= 3:
            fence = (
                marker.group("marker")[0],
                len(marker.group("marker")),
                offset,
            )
            continue
        if HTML_BLOCK_START_RE.match(raw):
            # The line opens an HTML block, so all of it is raw HTML: a closer
            # after a same-line `-->` is not prose either. Stripping the comment
            # first left `Fixes #7` behind and invented a close (#234, #241).
            # Only an opener without `-->` carries the comment state forward.
            if "-->" not in raw:
                in_comment = True
            continue
        line = raw
        while True:
            start = line.find("<!--")
            if start == -1:
                break
            end = line.find("-->", start + 4)
            if end == -1:
                in_comment = True
                line = line[:start]
                break
            line = line[:start] + line[end + 3 :]
        yield line


def readable_line(line: str) -> str:
    """Drop the list and emphasis markers a closing keyword may sit behind.

    GitHub reads `- Fixes #4` and `**Fixes #5**` as closers, so a scanner that only
    accepts a bare line turns a real close into a silent miss — the same defect as
    a fabricated record, in the other direction (#225 review B2). A heading marker
    is *not* stripped: this stays fail-closed and a divergence is reported instead.
    """
    text = line.lstrip()
    while True:
        shorter = LIST_PREFIX_RE.sub("", text, count=1)
        if shorter == text:
            break
        text = shorter
    return BOLD_PREFIX_RE.sub("", text, count=1).lstrip()


def closing_issues(body: str) -> list[int]:
    """Issue numbers a pull request body closes, the way GitHub reads them.

    Only a line that *starts* with a closing keyword counts: a reference inside a
    fenced block, an indented code block, a blockquote, or mid-sentence ("this does
    not fix #7") closes nothing. Every `#n` after the keyword on that line is
    collected. A fence is opened by three or more backticks *or* tildes and is
    closed only by the same character, at least as long, with no info string.
    """
    numbers: set[int] = set()
    for raw in visible_lines(body):
        if INDENTED_CODE_RE.match(raw) or raw.lstrip().startswith(">"):
            continue
        match = CLOSING_LINE_RE.match(readable_line(raw))
        if not match:
            continue
        for number in REFERENCE_RE.findall(match.group(1)):
            numbers.add(int(number))
    return sorted(numbers)


def target_issues(
    candidates: list[int], lookup: "Callable[[int], dict[str, Any] | None]"
) -> tuple[list[int], list[int]]:
    """Split the candidates into `(targets, unresolved)`.

    GitHub does not close a pull request for `Fixes #<pr>`, so treating a PR
    number as a delivery target would write a false record; an open issue is no
    target either. A lookup that *fails* is neither: the number is returned as
    unresolved so the caller can hold it, because dropping it wrote no record and
    left the run green — the fail-open this module exists to prevent (#225 review
    B5).
    """
    targets: list[int] = []
    unresolved: list[int] = []
    for number in candidates:
        issue = lookup(number)
        if issue is None:
            unresolved.append(number)
            continue
        if "pull_request" in issue:
            continue
        if str(issue.get("state") or "") != "closed":
            continue
        targets.append(number)
    return targets, unresolved


def evaluate(facts: dict[str, Any]) -> dict[str, Any]:
    """Decide what to write for a closed pull request.

    Returns `{"action", "issues", "record", "reason"}` where action is `post`
    (write the four lines), `hold` (no record; label `record-pending`) or
    `ignore` (nothing to do).

    A caller that passes no `targets` falls back to `closing_issues()` on the body,
    and that scan can over-read: a closing keyword in a blockquote or another
    non-closing context is still counted, because the scanner reconstructs the
    renderer instead of asking it. The fallback is a reading, not the authority —
    `main()` narrows it with `verified_targets(scanned, closed)` against the closing
    references GitHub itself reports, so an over-read here cannot write a record for
    a card that was never closed.
    """
    if not facts.get("merged"):
        return {"action": "ignore", "issues": [], "record": None, "reason": "not merged"}
    targets = facts.get("targets")
    issues = (
        [int(number) for number in targets]
        if isinstance(targets, list)
        else closing_issues(str(facts.get("pr_body") or ""))
    )
    if not issues:
        return {
            "action": "ignore",
            "issues": [],
            "record": None,
            "reason": "no closing keyword in the pull request body",
        }

    if facts.get("existing_record"):
        return {
            "action": "ignore",
            "issues": issues,
            "record": None,
            "reason": "the delivery record is already on the card",
        }

    merge_sha = str(facts.get("merge_sha") or "")
    head_sha = str(facts.get("head_sha") or "")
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
    if not head_sha:
        return {
            "action": "hold",
            "issues": issues,
            "record": None,
            "reason": "the pull request head SHA is unknown",
        }
    # The PASS binds the *head* the reviewer read; `merge_commit_sha` is the
    # squash commit on main. A squash merge makes those different by design.
    if (
        verdict.get("state") != "approved"
        or str(verdict.get("sha") or "") != head_sha
        or str(verdict.get("reviewer") or "") != reviewer
    ):
        return {
            "action": "hold",
            "issues": issues,
            "record": None,
            "reason": f"no PASS by {reviewer} at the head {head_sha[:7] or '?'}",
        }

    pr = facts.get("pr_number")
    record = "\n".join(
        [
            f"Close: delivered {merge_sha}",
            f"Evidence: #{pr} merged as {merge_sha}",
            f"Decided-by: {facts.get('merger') or 'unknown'}",
            f"Approved-by: {reviewer} (verdict {verdict.get('id')} at {head_sha})",
        ]
    )
    return {"action": "post", "issues": issues, "record": record, "reason": "record written"}


def _request(url: str, method: str = "GET", data: dict[str, Any] | None = None) -> Any:
    if not TOKEN:
        raise RuntimeError("GITHUB_TOKEN is required")
    request = urllib.request.Request(
        url,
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
        raise RuntimeError(f"GitHub API {exc.code} {url}: {body}") from exc


def api(path: str, method: str = "GET", data: dict[str, Any] | None = None) -> Any:
    return _request(f"{API}/repos/{REPO}{path}", method, data)


def graphql(query: str, variables: dict[str, Any]) -> Any:
    return _request(f"{API}/graphql", "POST", {"query": query, "variables": variables})


def github_closing_issues(pr: int) -> list[int] | None:
    """The issues GitHub itself links as closed by `pr`, or None when unknown.

    The body scan reconstructs GitHub's rules; this is the fact it is measured
    against. None means the question could not be asked (no repository, no number
    or a failed call); a merged run then exits through `hold_unverified()` — the
    scan never records alone.
    """
    owner, _, name = REPO.partition("/")
    if not pr or not owner or not name:
        return None
    try:
        payload = graphql(
            CLOSING_REFS_QUERY, {"owner": owner, "name": name, "number": int(pr)}
        )
    except RuntimeError as error:
        print(f"close-record: cannot read the closing references of #{pr}: {error}")
        return None
    try:
        nodes = (payload.get("data") or {}).get("repository", {}).get("pullRequest", {})
        nodes = (nodes.get("closingIssuesReferences") or {}).get("nodes") or []
        return sorted({int(node["number"]) for node in nodes if node})
    except (AttributeError, KeyError, TypeError, ValueError):
        print(f"close-record: unreadable closing references in the answer for #{pr}")
        return None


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
    return verdict_comment(
        api(f"/issues/{pr}/comments?per_page=100"), merge_sha, reviewer
    )


def verdict_comment(
    comments: list[dict[str, Any]], head_sha: str, reviewer: str
) -> dict[str, Any] | None:
    """The newest reviewer comment the gate itself would read as a PASS at `head_sha`.

    A bare substring search accepted the sentence "post `Verdict: PASS at <sha>`
    only when green" as an approval, and a blockquote of an old verdict too. The
    matcher is `review_gate.parse_verdict`: an unquoted, unfenced line that starts
    with the verdict marker, with no withdrawal before it.
    """
    for comment in reversed(comments):
        if str((comment.get("user") or {}).get("login") or "") != reviewer:
            continue
        body = str(comment.get("body") or "")
        if review_gate.parse_verdict(body) != "PASS":
            continue
        if not review_gate.references_head(body, head_sha):
            continue
        return {
            "state": "approved",
            "sha": head_sha,
            "reviewer": reviewer,
            "id": comment.get("id"),
        }
    return None


def has_record(issue: int, merge_sha: str) -> bool:
    """True when this card already carries the record for this merge."""
    marker = f"Close: delivered {merge_sha}"
    for comment in api(f"/issues/{issue}/comments?per_page=100"):
        if str(comment.get("body") or "").startswith(marker):
            return True
    return False


def lookup_issue(number: int) -> dict[str, Any] | None:
    try:
        return api(f"/issues/{number}")
    except RuntimeError as error:
        print(f"close-record: cannot read #{number}: {error}")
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


def verified_targets(scanned: list[int], closed: list[int]) -> list[int]:
    """Bound what the scan read by what GitHub itself says the merge closed.

    The scan reconstructs GitHub's Markdown rules and it can over-read: a fence
    opened on a list-marker line (`- ```html`) or an indented block puts a
    `Fixes #n` in a code block that GitHub never renders as prose, and the scan
    then wrote a delivery record for a card that was never closed (#225 review
    S1). The closing references are the authority; the scan only orders them.
    """
    allowed = set(closed)
    return [number for number in scanned if number in allowed]


def hold_unreadable(pr: Any, closed: list[int], recorded: set[int]) -> int:
    """Label and fail on every issue GitHub closed that got no record.

    `main()` used to exit 0 and print one line when the scan read nothing, so a
    card GitHub closed left the job green with no record and no signal. The scan is
    the reconstruction; the pull request's closing references are the fact, and
    `recorded` is what this run actually delivered — a posted record, an existing
    one, or a card held with `record-pending`. Comparing the fact against the *scan*
    instead hid every target that was read but never written (#225 review B5).
    A re-run re-labels and fails again, which is idempotent for the label and
    noisy for the job — deliberate, since silence is the defect.
    """
    missed = [number for number in closed if number not in recorded]
    for number in missed:
        print(
            "::warning file=.github/scripts/close_record.py::"
            f"close-record: #{number} is closed by #{pr} but the body scan read no keyword for it"
        )
        ensure_label()
        api(f"/issues/{number}/labels", "POST", {"labels": [RECORD_PENDING_LABEL]})
    return len(missed)


def hold_unverified(pr: Any, scanned: list[int]) -> int:
    """Fail closed when the closing references cannot be read.

    With no fact to bound the scan, neither direction is safe: writing would trust
    a reconstruction that can over-read, and staying green would trust one that can
    under-read. So every card the scan read is held with `record-pending`, the
    warning is written, and the step fails (#225 review B5b, S1).
    """
    print(
        "::warning file=.github/scripts/close_record.py::"
        f"close-record: cannot read the closing references of #{pr}; "
        "the delivery record cannot be verified"
    )
    for number in scanned:
        print(
            "::warning file=.github/scripts/close_record.py::"
            f"close-record: #{number} may be closed by #{pr} but the closing references "
            "could not be read; holding it record-pending"
        )
        ensure_label()
        api(f"/issues/{number}/labels", "POST", {"labels": [RECORD_PENDING_LABEL]})
    return 1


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
    head_sha = str((pull.get("head") or {}).get("sha") or "")
    reviewer = required_reviewer()
    verdict = (
        find_verdict(int(pull.get("number")), head_sha, reviewer)
        if merged and head_sha and reviewer
        else None
    )
    scanned = closing_issues(str(pull.get("body") or ""))
    pr_number = pull.get("number")
    closed = (
        github_closing_issues(int(pr_number)) if merged and pr_number else None
    )
    if merged and closed is None:
        sys.exit(hold_unverified(pr_number, scanned))
    # A closed pull request always has a fact here (`closed is None` exited
    # above); an unmerged one has nothing to record and nothing to bound.
    candidates = verified_targets(scanned, closed or []) if merged else scanned
    # The bound is correct, but a dropped number used to leave no trace at all:
    # the run printed only "ignore — no closed issue is targeted", so an over-read
    # was invisible in production unless someone diffed the scan against GitHub's
    # answer by hand. Name each dropped number once, in scan order, so the bound
    # is observable. Which issues get a record does not change here.
    kept = set(candidates)
    for number in dict.fromkeys(scanned):
        if number not in kept:
            print(
                "::notice file=.github/scripts/close_record.py::"
                f"close-record: dropped #{number} — the scan read it, but GitHub "
                "does not list it as closed by this pull request"
            )
    targets, unresolved = target_issues(candidates, lookup_issue)
    recorded: set[int] = set()
    if merged:
        for number in unresolved:
            print(
                "::warning file=.github/scripts/close_record.py::"
                f"close-record: cannot read #{number}, so it is held record-pending"
            )
            ensure_label()
            api(f"/issues/{number}/labels", "POST", {"labels": [RECORD_PENDING_LABEL]})
            recorded.add(number)
    if not targets:
        print("close-record: ignore — no closed issue is targeted")
    for issue in targets:
        result = evaluate(
            {
                "pr_number": pull.get("number"),
                "targets": [issue],
                "merged": merged,
                "head_sha": head_sha,
                "merge_sha": merge_sha,
                "existing_record": has_record(issue, merge_sha) if merge_sha else False,
                "merger": ((pull.get("merged_by") or {}).get("login")),
                "required_reviewer": reviewer,
                "verdict": verdict,
            }
        )
        print(f"close-record: #{issue} {result['action']} — {result['reason']}")
        if result["action"] == "post":
            api(f"/issues/{issue}/comments", "POST", {"body": result["record"]})
            recorded.add(issue)
        elif result["action"] == "hold":
            ensure_label()
            api(
                f"/issues/{issue}/labels",
                "POST",
                {"labels": [RECORD_PENDING_LABEL]},
            )
            recorded.add(issue)
        elif merged:
            # `ignore` on a merged pull request means the record is already there.
            recorded.add(issue)
    missed = hold_unreadable(pr_number, closed, recorded) if closed is not None else 0
    if missed or unresolved:
        sys.exit(1)


if __name__ == "__main__":
    main()
