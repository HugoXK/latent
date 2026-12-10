"""Require a PASS from the configured reviewer at the pull request tip.

The reviewer identity is separate from the author identity. The reviewer may
post a verdict in any of three places:

  - a pull request review (APPROVED, or a body with `Verdict: PASS`);
  - a pull request issue comment containing the head SHA and a PASS verdict;
  - a commit comment on the head SHA (the current HugoXK-bot behaviour).

The newest verdict at the head SHA is the one that counts. A new commit moves the
head, so an older PASS no longer applies. A REQUEST_CHANGES at the head SHA is a
block that a later PASS alone does not retire: the PASS must name that review
object (`Supersedes: <review-id>`) and a human must record its dismissal
(`Dismiss: <review-id> at <head-sha>`), or the gate fails closed (#278).

A pull request is never waived by path: every pull request needs a verdict
at its head SHA. An
explicit REQUEST_CHANGES still blocks; an explicit PASS still counts. Code, CI,
schema and vertical changes never qualify.

This script is read-only with respect to the pull request; it executes no pull
request code. It creates the required `review-gate` check run on the head SHA so
the gate also works for commit comments, which do not trigger a workflow.
"""

from __future__ import annotations

import json
import os
import re
import sys
import time
import urllib.error
import urllib.request
from typing import Any

API = os.environ.get("GITHUB_API_URL", "https://api.github.com").rstrip("/")
REPO = os.environ.get("GITHUB_REPOSITORY", "")
TOKEN = os.environ.get("GITHUB_TOKEN") or os.environ.get("GH_TOKEN") or ""
REVIEWER_FALLBACK = os.environ.get("REVIEWER_LOGIN", "HugoXK-bot")
CHECK_NAME = "review-gate"
VERDICT_LINE_RE = re.compile(
    r"^(?:Verdict\s*:\s*|##\s*Review\s*[—-]\s*)(PASS|REQUEST_CHANGES)\b",
    re.IGNORECASE,
)
# #429: an APPROVED review's `commit_id` is not evidence of which tree it read —
# GitHub moves that field to the new head when the branch moves, while the body
# keeps naming the sha the reviewer actually read. The body's sha decides.
APPROVAL_SHA_RE = re.compile(
    r"^\s*(?:Verdict\s*:\s*|##\s*Review\s*[—-]\s*)PASS\s+at\s+([0-9a-f]{7,40})\b",
    re.IGNORECASE | re.MULTILINE,
)
FENCE_RE = re.compile(r"^(?P<marker>`{3,}|~{3,})")
# An inline code span is still prose to GitHub's line filter, but it is an
# example, not a claim about the tree the reviewer read. `references_head` strips
# these before looking for a sha, so `I read `<head>`` cannot bind a bare verdict
# (#481).
INLINE_CODE_RE = re.compile(
    r"(?P<ticks>`+)(?P<code>.+?)(?P=ticks)", re.DOTALL
)
# A list item marker and the spaces after it. The content column is where the
# item's own content starts, which is what a fence inside the item is measured
# from (#240).
LIST_ITEM_RE = re.compile(r"^(?P<marker>[-+*]|\d{1,9}[.)])(?P<space> +)(?P<content>\S)")
WITHDRAW_RE = re.compile(
    r"\b(withdraw|withdrawn|retract|retracted|supersede|superseded|void)\b",
    re.IGNORECASE,
)
# #278: a block at the head SHA is retired by two records, never by a later PASS:
# the reviewer names the review object it supersedes, and a human records the
# dismissal. Both grammars are whole lines so a quoted example is not a record.
SUPERSEDE_LINE_RE = re.compile(
    r"^Supersedes:\s*(?P<review_id>[0-9]{5,12})\s*$", re.IGNORECASE
)
DISMISS_LINE_RE = re.compile(
    r"^Dismiss:\s*(?P<review_id>[0-9]{5,12})\s+at\s+(?P<sha>[0-9a-fA-F]{40})\s*$",
    re.IGNORECASE,
)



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
            "User-Agent": "latent-review-gate",
        },
    )
    try:
        with urllib.request.urlopen(request, timeout=30) as response:
            raw = response.read().decode()
            return json.loads(raw) if raw else {}
    except urllib.error.HTTPError as exc:
        body = exc.read().decode(errors="replace")[:300]
        raise RuntimeError(f"GitHub API {exc.code} {path}: {body}") from exc


def load_policy() -> dict[str, Any]:
    """Read the policy from the base branch checkout."""
    try:
        with open(".github/agent/review-policy.json", encoding="utf-8") as handle:
            value = json.load(handle)
        return value if isinstance(value, dict) else {}
    except (FileNotFoundError, json.JSONDecodeError):
        return {}


def reviewer_login(policy: dict[str, Any] | None = None) -> str:
    policy = policy if policy is not None else load_policy()
    value = policy.get("requiredPass")
    if isinstance(value, str) and value.strip():
        return value.strip()
    return REVIEWER_FALLBACK


def list_content_column(expanded: str, indent: int) -> int | None:
    """Return the content column of a list item that starts on this line.

    `expanded` is the tab-expanded line and `indent` its leading spaces. A marker
    takes one to four spaces before its content; five or more means an indented
    code block inside the item, where the content column is one space past the
    marker (#240).
    """
    match = LIST_ITEM_RE.match(expanded[indent:])
    if match is None:
        return None
    spaces = len(match.group("space"))
    return indent + len(match.group("marker")) + (spaces if spaces <= 4 else 1)


def prose_lines(body: str) -> Iterator[tuple[int, str]]:
    """Yield (line index, stripped line) only for lines GitHub renders as prose.

    Every marker this gate reads goes through here, so `Verdict:`, `Supersedes:`
    and `Dismiss:` stand or fall under one set of container rules: a line inside
    a fence, inside a blockquote, or four spaces past its container is quoted
    content, not a record (#140, #240, #248, #278).
    """
    lines = (body or "").splitlines()
    # A fence is opened and closed by the same marker run: three or more
    # backticks or tildes, CommonMark's both. Tildes were read as prose, so a
    # quoted PASS inside one scored as a verdict (#140). The marker is tracked
    # rather than toggled, so a `~~~` line inside a ``` fence cannot close it by
    # mistake: the safe direction is always "nothing scores".
    fence: str | None = None
    # Content columns of the list items still open, outermost first. A four-space
    # line is an indented code block at the document margin but an item's *content*
    # once a list is open, so whether a fence opens is measured from the innermost
    # item's content column, not from the margin (#240). The close rule below is
    # untouched: a fence that opens deeper inside a list item still never closes,
    # which keeps that case fail-closed.
    list_columns: list[int] = []
    for index, raw in enumerate(lines):
        stripped = raw.strip()
        expanded = raw.expandtabs(4)
        indent = len(expanded) - len(expanded.lstrip(" "))
        if fence is None and stripped:
            # A non-blank line outdented past an item's content column ends that
            # item, so the innermost surviving item — or the margin — is this
            # line's container. A blank line ends neither.
            while list_columns and indent < list_columns[-1]:
                list_columns.pop()
            # A line at four spaces past its container is an indented code block in
            # GFM even when it starts with `-` or `1.`, so it opens no item. Trusting
            # the marker at any indent let a code block raise the container and hand
            # the `Verdict:` beneath it to `VERDICT_LINE_RE` — a fail-open, because
            # GitHub renders that line as code (#248).
            container_now = list_columns[-1] if list_columns else 0
            if indent <= container_now + 3:
                item_column = list_content_column(expanded, indent)
                if item_column is not None:
                    list_columns.append(item_column)
        container = list_columns[-1] if list_columns else 0
        marker = FENCE_RE.match(stripped)
        if marker:
            run = marker.group("marker")
            # CommonMark: a closing fence line holds the run and optional spaces,
            # nothing else, and it may be indented at most three spaces. A fourth
            # space or a tab makes the line *content*, so the fence stays open and
            # a quoted PASS under it is still quoted — the column is measured after
            # expandtabs because a tab is a four-space indent (#140 review).
            # "~~~~ text" is a *paragraph* while a fence is open for the same
            # reason: accepting either turned the prose under it back into scored
            # verdict lines, the fail-open #140 forbids.
            if fence is None:
                # A fence may be indented at most three spaces past its container:
                # the document margin, or the content column of the list item it
                # sits in. Four spaces past it is an indented code block in either
                # container, and opening a fence on that line became one no legal
                # close line could end, hiding a real verdict after it (#240).
                if indent <= container + 3:
                    fence = run
            elif (
                run[0] == fence[0]
                and len(run) >= len(fence)
                and indent <= 3
                and not stripped[len(run) :].strip()
            ):
                fence = None
            continue
        if fence is not None:
            continue
        # An indented code block is content, not prose: a `Verdict:` line that
        # GitHub renders as code must not score, and the block ends at the first
        # line back inside the container's three-space allowance (#240).
        if indent >= container + 4:
            continue
        if raw.lstrip().startswith(">"):
            continue
        yield index, stripped


def verdict_records(body: str) -> Iterator[tuple[str, str | None, int]]:
    """Every prose verdict line, in order: (verdict, sha it names, line index).

    The sha is read from the verdict line itself, so a `Verdict: PASS at <head>`
    inside a fence or a blockquote cannot reach the APPROVED channel through a
    whole-body regex.
    """
    for index, stripped in prose_lines(body):
        match = VERDICT_LINE_RE.match(stripped)
        if not match:
            continue
        verdict = match.group(1).upper()
        sha = APPROVAL_SHA_RE.match(stripped)
        yield verdict, sha.group(1).lower() if sha else None, index


def withdrawn_before(body: str, index: int) -> bool:
    lines = (body or "").splitlines()
    return any(WITHDRAW_RE.search(raw) for raw in lines[: index + 1])


def parse_verdict(body: str) -> str | None:
    """Read a verdict only from a verdict line that starts a line.

    A withdrawal comment often quotes the verdict it retracts inside a blockquote
    or a fenced block; scanning the whole body turned "I withdraw my earlier
    approval ... Verdict: PASS at abc1234 ..." into a PASS. Only an unquoted,
    unfenced line beginning with the verdict marker counts, and a withdrawal
    marker before that line makes the comment score nothing.
    """
    for verdict, _sha, index in verdict_records(body):
        if withdrawn_before(body, index):
            return None
        return verdict
    return None


def parse_supersedes(body: str) -> list[int]:
    """Every `Supersedes: <review-id>` record in the body, in body order."""
    return [
        int(match.group("review_id"))
        for _, stripped in prose_lines(body)
        if (match := SUPERSEDE_LINE_RE.match(stripped))
    ]


def parse_supersede(body: str) -> int | None:
    """The first `Supersedes: <review-id>` record, or None."""
    found = parse_supersedes(body)
    return found[0] if found else None


def parse_dismiss(body: str) -> tuple[int, str] | None:
    """A human `Dismiss: <review-id> at <40-hex sha>` record, or None."""
    for _, stripped in prose_lines(body):
        match = DISMISS_LINE_RE.match(stripped)
        if match:
            return int(match.group("review_id")), match.group("sha").lower()
    return None


SPLIT_CEILING = 800

# The same table `verdict-lint.sh` counts, so a PASS that is lint-clean is not
# gate-invalid on the same citation. Extensionless build files are named
# explicitly because a Dockerfile or a Makefile has no suffix to match.
FILE_REF_RE = re.compile(
    r"(?:(?P<bare>Makefile|Dockerfile)|(?P<path>[A-Za-z0-9_][\w./-]*\.(?:ts|tsx|js|jsx|mjs|cjs"
    r"|py|md|rst|json|ya?ml|sh|bash|sql|html|css|scss|go|rs|toml|cfg|ini|mk|proto)))"
    r":(?P<line>\d+)"
)

SECTION_END_RE = re.compile(r"^(?:#{1,6}\s|Ran:|Not run:|Written-by:|\*\*Ran:)")
# Anchored at column 0, like the lint: an indented `Ran:` sits inside a quote, not
# in the verdict, and a sentence that mentions the label is not the evidence.
RAN_RE = re.compile(r"^(?:- )?Ran:\s*(?P<tail>.+)$", re.MULTILINE)
ADDRESSED_RE = re.compile(r"^(?:#{1,6}\s*Addressed\b|Addressed:)", re.MULTILINE)
SPLIT_RE = re.compile(r"^#{1,6}\s*Split\b", re.MULTILINE)


def section_lines(body: str, marker: str) -> list[str] | None:
    """The lines under a `Diff review:` style marker, or None when it is absent.

    The block ends at the next heading or at a line that starts a different
    section, so a `file:line` mentioned in `Ran:` or in a closing note cannot
    stand in for a reviewed line.
    """
    label = marker.rstrip(":")
    # The marker line opens the section and may carry the first reference itself:
    # `Diff review: one file at \`a.ts:1\` and \`b.ts:2\`.` is what the lint counts,
    # so the remainder of the line is the block's first line.
    opener = re.compile(
        rf"^(?:#{{1,6}}\s*)?{re.escape(label)}:(?P<rest>.*)$|"
        rf"^(?:#{{1,6}}\s*)?{re.escape(label)}$",
        re.IGNORECASE,
    )
    lines = (body or "").splitlines()
    for index, line in enumerate(lines):
        found = opener.match(line.strip())
        if found:
            block: list[str] = []
            rest = (found.groupdict().get("rest") or "").strip()
            if rest:
                block.append(rest)
            for follow in lines[index + 1 :]:
                if SECTION_END_RE.match(follow.strip()) and follow.strip():
                    break
                block.append(follow)
            return block
    return None


def verdict_quality_problems(
    body: str, changed_lines: int, after_changes_requested: bool
) -> list[str]:
    """Why a PASS is not a review a person can check, or an empty list.

    `#375` merged on an APPROVED review that named no file, no command and said
    nothing about the review before it. The state of a review says who clicked
    which button; this says whether the body behind the button holds up.
    """
    problems: list[str] = []
    review_block = section_lines(body, "Diff review:")
    if review_block is None:
        problems.append("missing 'Diff review:' section")
    else:
        refs = {
            f"{match.group('bare') or match.group('path')}:{match.group('line')}"
            for line in review_block
            for match in FILE_REF_RE.finditer(line)
        }
        if len(refs) < 2:
            problems.append(
                f"'Diff review:' names {len(refs)} distinct file:line reference(s); "
                "two are required"
            )

    ran = RAN_RE.search(body or "")
    tail = ran.group("tail") if ran else ""
    if not ran or "`" not in tail:
        problems.append("'Ran:' names no backticked command")

    if after_changes_requested and not ADDRESSED_RE.search(body or ""):
        problems.append(
            "'Addressed:' is missing although a CHANGES_REQUESTED came before this PASS"
        )

    if changed_lines > SPLIT_CEILING and not SPLIT_RE.search(body or ""):
        problems.append(
            f"the diff is {changed_lines} lines, past the {SPLIT_CEILING}-line ceiling, "
            "and there is no '## Split' note"
        )

    return problems


# A lockfile is regenerated, not reviewed, so it does not count toward the ceiling a
# reviewer must answer with `## Split`. Everything else is the raw diff: the rule is
# about how much a person has to read, and this is the closest cheap proxy.
UNREVIEWED_FILES = frozenset({"pnpm-lock.yaml"})


def changed_lines(number: int) -> int:
    """Size of the change a reviewer actually reads, additions plus deletions."""
    total = 0
    for entry in api(f"/pulls/{number}/files?per_page=300") or []:
        if str(entry.get("filename") or "") in UNREVIEWED_FILES:
            continue
        total += int(entry.get("additions") or 0) + int(entry.get("deletions") or 0)
    return total


def approval_sha(body: str) -> str | None:
    """The sha an APPROVED review's prose verdict names, if any (#429, #481).

    This does not run its own regex over the whole body: `verdict_records` has
    already decided which lines are records, so a fenced or quoted
    `Verdict: PASS at ...` never reaches here. A heading-only `## Review — PASS`
    followed by a `Verdict: PASS at <sha>` line still resolves, because the sha
    is read from the first prose PASS line that carries one.
    """
    for verdict, sha, index in verdict_records(body):
        if verdict != "PASS" or sha is None:
            continue
        if withdrawn_before(body, index):
            return None
        return sha
    return None


def names_head(sha: str, head: str) -> bool:
    """A 7–40 hex prefix matches the head it abbreviates (#429 AC1)."""
    return head.lower().startswith(sha.lower())


def without_code_spans(text: str) -> str:
    """Drop inline code spans from prose text (#481).

    `prose_lines` has already removed fenced and quoted lines; a backtick pair
    inside a surviving line is still code to GitHub. The head mentioned in
    `I read `<sha>`` is an example, not the tree the reviewer read, so it must
    not satisfy `references_head`. Running the stripper over the joined prose
    lines also handles a span that wraps across a line break.
    """
    return INLINE_CODE_RE.sub("", text)


def references_head(body: str, head: str) -> bool:
    """The head, or the seven-character prefix that names it, on a prose line.

    `prose_lines` decides which lines count, exactly as it does for a verdict:
    a sha inside a fence, a blockquote or an indented block is quoted content,
    not a head reference (#481). Inline code spans are removed from the surviving
    prose for the same reason: ``I read `<sha>` `` is an example, not a claim
    about this tree. A bare `Verdict: PASS` above a quoted or backticked sha
    therefore names no head on either PASS channel.
    """
    lowered = head.lower()
    prefix = lowered[:7]
    prose = without_code_spans(
        "\n".join(line for _, line in prose_lines(body))
    ).lower()
    return lowered in prose or prefix in prose


def event() -> dict[str, Any]:
    path = os.environ.get("GITHUB_EVENT_PATH", "")
    if not path:
        return {}
    try:
        with open(path, encoding="utf-8") as handle:
            return json.load(handle)
    except (FileNotFoundError, json.JSONDecodeError):
        return {}


def pull_numbers(payload: dict[str, Any]) -> list[int]:
    name = os.environ.get("GITHUB_EVENT_NAME", "")
    if name in ("pull_request", "pull_request_review", "pull_request_target"):
        number = payload.get("pull_request", {}).get("number")
        return [int(number)] if number else []
    if name == "issue_comment":
        issue = payload.get("issue", {})
        if issue.get("pull_request") and issue.get("number"):
            return [int(issue["number"])]
        return []
    if name == "commit_comment":
        sha = str(payload.get("comment", {}).get("commit_id") or "")
        if not sha:
            return []
        pulls = api(f"/commits/{sha}/pulls?per_page=100")
        open_pulls = [
            int(pull["number"])
            for pull in pulls
            if str(pull.get("state", "")) == "open"
        ]
        # One commit can sit at the head of several open PRs (stacked branches).
        # Scoring it for all of them would let one verdict cover several PRs, so
        # refuse to attribute it at all.
        return open_pulls if len(open_pulls) == 1 else []
    explicit = os.environ.get("PR") or payload.get("inputs", {}).get("pr")
    if explicit:
        return [int(explicit)]
    open_pulls = api("/pulls?state=open&per_page=100")
    return [int(pull["number"]) for pull in open_pulls]


def policy_writers(policy: dict[str, Any] | None = None) -> list[str]:
    """Logins allowed to record a human dismissal; the reviewer is never one."""
    policy = policy if policy is not None else load_policy()
    value = policy.get("writers")
    if not isinstance(value, list):
        return []
    return [str(login) for login in value if str(login).strip()]


def unresolved_blocks(
    blocks: Sequence[dict[str, Any]],
    pass_body: str,
    dismissals: Sequence[tuple[int, str, str]],
    writers: Sequence[str],
    head: str,
) -> list[int]:
    """Blocks this PASS does not retire, in review order (#278 AC1, AC3, AC4).

    Retirement takes two records. The PASS names the review object
    (`Supersedes: <id>`), and a login in `writers`, other than the reviewer,
    recorded `Dismiss: <id> at <head>` in an issue comment. The id has to be the
    id of a `CHANGES_REQUESTED` review by the reviewer at this head, which is
    what `blocks` holds by construction: a string is never a credential, and an
    id that resolves to nothing, to someone else, or to an approval retires
    nothing (AC3).
    """
    named = set(parse_supersedes(pass_body))
    dismissed = {
        review_id
        for review_id, sha, login in dismissals
        if sha == head.lower() and login in writers
    }
    unresolved: list[int] = []
    for block in blocks:
        review_id = int(block.get("id") or 0)
        if review_id == 0 or review_id not in named or review_id not in dismissed:
            unresolved.append(review_id)
    return unresolved


def dismissed_ids(payload: dict[str, Any]) -> frozenset[int]:
    """The review objects this run's dismissal event killed (#499).

    The list can still answer `APPROVED` for an object GitHub killed seconds
    earlier; the event decides, not the read.
    """
    if os.environ.get("GITHUB_EVENT_NAME") != "pull_request_review":
        return frozenset()
    if str(payload.get("action", "")) != "dismissed":
        return frozenset()
    try:
        return frozenset({int((payload.get("review") or {}).get("id"))})
    except (TypeError, ValueError):
        return frozenset()


def review_fingerprint(reviews: list[dict[str, Any]], dismissed: frozenset[int]) -> str:
    """The object set this run scored; a change forces a rewrite (#499 AC3)."""
    seen = []
    for review in reviews:
        rid = int(review.get("id") or 0)
        state = "DISMISSED*" if rid in dismissed else str(review.get("state", "")).upper()
        seen.append(f"{rid}:{state}")
    return "reviews: " + (", ".join(sorted(seen)) or "none")


def newest_verdict(
    pull: dict[str, Any],
    reviewer: str,
    writers: Sequence[str] | None = None,
    dismissed: frozenset[int] = frozenset(),
    reviews: list[dict[str, Any]] | None = None,
) -> tuple[bool | None, str]:
    number = int(pull["number"])
    head = str(pull["head"]["sha"])
    author = str(pull.get("user", {}).get("login", ""))
    if author == reviewer:
        return (
            False,
            f"{reviewer} is the pull request author; identities must be separate",
        )
    head_commit = api(f"/commits/{head}")
    head_author = str(((head_commit or {}).get("author") or {}).get("login") or "")
    if head_author == reviewer:
        return (
            False,
            f"{reviewer} authored the head commit {head[:7]}; identities must be separate",
        )

    # A dismissal needs a human login: the reviewer cannot retire its own block.
    human_writers = [
        login
        for login in (writers if writers is not None else policy_writers())
        if login and login != reviewer
    ]

    verdicts: list[tuple[str, str, str]] = []

    if reviews is None:
        reviews = api(f"/pulls/{number}/reviews?per_page=100")
    bodies: dict[str, str] = {}
    earlier_changes: list[str] = []
    # A CHANGES_REQUESTED at this head SHA is a block that two records have to
    # retire; one at an older commit moved with its head and is already void.
    blocks: list[dict[str, Any]] = []
    refused_approvals: list[str] = []
    for review in reviews:
        if int(review.get("id") or 0) in dismissed:
            # Dead at the head even while this read still calls it APPROVED.
            continue
        if str(review.get("user", {}).get("login", "")) != reviewer:
            continue
        state = str(review.get("state", "")).upper()
        stamp = str(review.get("submitted_at") or "")
        if state == "CHANGES_REQUESTED":
            earlier_changes.append(stamp)
        if state == "APPROVED":
            # AC2: judge by the body, not by `commit_id`. AC3: an APPROVED body
            # with no parseable sha is refused, and the refusal names the object,
            # its commit_id, the sha the body names and the head.
            body = str(review.get("body") or "")
            named = approval_sha(body)
            if named is None or not names_head(named, head):
                refused_approvals.append(
                    f"review {review.get('id')} state=APPROVED "
                    f"commit_id={review.get('commit_id')} "
                    f"body-names={named or 'none'} head={head}"
                )
                continue
            verdicts.append((stamp, "PASS", "approving review"))
            bodies[stamp] = body
        elif str(review.get("commit_id", "")) != head:
            continue
        elif state == "CHANGES_REQUESTED":
            blocks.append(review)
            verdicts.append((stamp, "REQUEST_CHANGES", "changes-requested review"))
        elif state == "COMMENTED":
            body = str(review.get("body") or "")
            # #481: channel 2 binds to the head like the PR-comment channel
            # below. If the PASS line names a sha, that sha is the tree the
            # reviewer read, so a head mentioned elsewhere in prose cannot make
            # an older tree current. A bare PASS still needs a prose head
            # reference of its own.
            verdict = parse_verdict(body)
            if not verdict:
                continue
            if verdict == "PASS":
                named = approval_sha(body)
                if named is not None:
                    if not names_head(named, head):
                        continue
                elif not references_head(body, head):
                    continue
            elif not references_head(body, head):
                continue
            verdicts.append((stamp, verdict, "review comment"))
            bodies[stamp] = body

    comments = api(f"/issues/{number}/comments?per_page=100")
    # A dismissal is a record from a person, so every comment is read for one,
    # not only the reviewer's.
    dismissals: list[tuple[int, str, str]] = []
    for comment in comments:
        record = parse_dismiss(str(comment.get("body") or ""))
        if record is not None:
            dismissals.append(
                (
                    record[0],
                    record[1],
                    str(comment.get("user", {}).get("login", "")),
                )
            )
    # #479: these two channels are for a PASS. A `REQUEST_CHANGES` here has no
    # review object and therefore no id for the `Supersedes:`/`Dismiss:` grammar,
    # so counting it made it a verdict without a block: a later PASS retired it
    # silently and a later comment could override a PASS. A block is a
    # `CHANGES_REQUESTED` review only.
    for comment in comments:
        if str(comment.get("user", {}).get("login", "")) != reviewer:
            continue
        body = str(comment.get("body") or "")
        if not references_head(body, head):
            continue
        verdict = parse_verdict(body)
        if verdict == "PASS":
            stamp = str(comment.get("created_at") or "")
            verdicts.append((stamp, verdict, "pull request comment"))
            bodies[stamp] = body

    commit_comments = api(f"/commits/{head}/comments?per_page=100")
    for comment in commit_comments:
        if str(comment.get("user", {}).get("login", "")) != reviewer:
            continue
        verdict = parse_verdict(str(comment.get("body") or ""))
        if verdict == "PASS":
            stamp = str(comment.get("created_at") or "")
            verdicts.append((stamp, verdict, "commit comment"))
            bodies[stamp] = str(comment.get("body") or "")

    if not verdicts:
        detail = f"no verdict from {reviewer} at {head[:7]}"
        if refused_approvals:
            detail += ": " + "; ".join(refused_approvals)
        return None, detail

    verdicts.sort(key=lambda item: item[0])
    stamp, verdict, source = verdicts[-1]
    if verdict == "PASS":
        open_blocks = unresolved_blocks(
            blocks, bodies.get(stamp, ""), dismissals, human_writers, head
        )
        if open_blocks:
            named = ", ".join(f"review {review_id}" for review_id in open_blocks)
            return (
                False,
                f"mixed state at {head[:7]}: CHANGES_REQUESTED {named} is not "
                "retired; a later PASS alone does not retire a block, which takes "
                "`Supersedes: <review-id>` in the PASS and a human "
                "`Dismiss: <review-id> at <head-sha>`",
            )
        problems = verdict_quality_problems(
            bodies.get(stamp, ""),
            changed_lines(number),
            any(change < stamp for change in earlier_changes),
        )
        if problems:
            return (
                False,
                f"{reviewer} PASS at {head[:7]} is not checkable: " + "; ".join(problems),
            )
        return True, f"{reviewer} PASS at {head[:7]} ({source}, {stamp})"
    return False, f"{reviewer} REQUEST_CHANGES at {head[:7]} ({source}, {stamp})"


def evaluate(
    pull: dict[str, Any],
    reviewer: str,
    writers: Sequence[str] | None = None,
    dismissed: frozenset[int] = frozenset(),
    reviews: list[dict[str, Any]] | None = None,
) -> tuple[bool, str]:
    head = str(pull["head"]["sha"])
    verdict, detail = newest_verdict(
        pull, reviewer, writers, dismissed, reviews
    )
    if verdict is not None:
        return verdict, detail
    return False, detail


def latest_check(head: str) -> dict[str, Any] | None:
    data = api(
        f"/commits/{head}/check-runs?check_name={CHECK_NAME}&filter=latest&per_page=100"
    )
    runs = data.get("check_runs", [])
    return runs[0] if runs else None


def posted_checks(head: str) -> list[dict[str, Any]]:
    """Every `review-gate` row at `head`, not only the newest one (`#631`).

    `#616`'s readback race and a second dispatch for the same head look the same
    to `filter=latest`: the newest row can belong to the other dispatch. The id
    this run wrote is only observable in the full list, and the id — not the
    conclusion — is the property that names *this* dispatch's row.
    """
    data = api(
        f"/commits/{head}/check-runs?check_name={CHECK_NAME}&filter=all&per_page=100"
    )
    return list(data.get("check_runs", []))


# `#631`: how long `verify_posted` keeps re-reading after a write before it
# calls the write lost. 10 x 3s = 30s, well inside the workflow's
# `timeout-minutes: 5`.
VERIFY_READBACK_ATTEMPTS = 10
VERIFY_READBACK_INTERVAL_SECONDS = 3.0

CANCELLED_SUITES = {"cancelled", "timed_out"}


def readback_conflict(head: str, current: dict[str, Any]) -> str | None:
    """Why the run `filter=latest` returned may not be the published gate, or None.

    `#607`: the old early return trusted one check-run. That is a statement about
    a row in the check API, not about what the merge end accepts: `cbe934ae` had
    a latest SUCCESS in a COMPLETED/SUCCESS suite and the merge endpoint still
    answered 405 `Required status check "review-gate" is expected.`

    Two conditions the check API can show are falsifiable, so they are checked:

    - `filter=all` has a newer review-gate run than the one `filter=latest`
      returned;
    - the newest run lives in a CANCELLED or TIMED_OUT suite, which the merge
      probe treats as absent (`#572`).

    It does not call the merge endpoint: a probe that succeeded would merge, and
    a probe that failed is the only signal that would distinguish `cbe934ae` from
    a healthy head. The PR says that limit instead of pretending this detects it.
    """
    data = api(
        f"/commits/{head}/check-runs?check_name={CHECK_NAME}&filter=all&per_page=100"
    )
    runs = data.get("check_runs") or []
    current_id = str(current.get("id") or "")
    if not runs:
        return (
            f"filter=latest returned check-run {current_id or 'none'} at {head} "
            "but filter=all returned no review-gate run"
        )
    newest = max(
        runs,
        key=lambda item: (
            str(item.get("started_at") or item.get("completed_at") or ""),
            int(item.get("id") or 0),
        ),
    )
    if current_id and str(newest.get("id") or "") != current_id:
        return (
            f"check-run {current_id} is not the newest review-gate run at {head}: "
            f"check-run {newest.get('id')} ({newest.get('conclusion')}) "
            f"started {newest.get('started_at')}"
        )
    suite = newest.get("check_suite") or {}
    suite_id = suite.get("id")
    if not suite_id:
        return (
            f"check-run {newest.get('id')} at {head} names no check-suite, "
            "so the suite's conclusion cannot be read"
        )
    suite_info = api(f"/check-suites/{suite_id}")
    conclusion = str(suite_info.get("conclusion") or "").lower()
    if conclusion in CANCELLED_SUITES:
        return (
            f"check-run {newest.get('id')} lives in {conclusion.upper()} "
            f"suite {suite_id} at {head}"
        )
    return None


def publish_check(
    pull: dict[str, Any],
    ok: bool,
    detail: str,
    fingerprint: str | None = None,
    *,
    require_id: bool = True,
    readback: bool = False,
) -> None:
    head = str(pull["head"]["sha"])
    conclusion = "success" if ok else "failure"
    output = {
        "title": f"review-gate: {'PASS' if ok else 'BLOCKED'}",
        "summary": detail,
    }
    if fingerprint is not None:
        output["text"] = fingerprint
    current = latest_check(head)
    if (
        current
        and current.get("status") == "completed"
        and current.get("conclusion") == conclusion
    ):
        current_output = current.get("output") or {}
        current_summary = str(current_output.get("summary") or "")
        same_objects = fingerprint is None or str(
            current_output.get("text") or ""
        ) == fingerprint
        if current_summary == detail and same_objects:
            # `#607`: "already published" is a claim about the check API, not
            # about what the merge end accepts. Re-read the all-runs list and the
            # suite before saying it; a conflict is red, not a silent exit 0.
            if readback:
                conflict = readback_conflict(head, current)
                if conflict:
                    print(f"::error title=review-gate::{conflict}")
                    sys.exit(1)
            # `#215`: a dispatch that skips and a dispatch that did nothing used
            # to read the same. Name the check, the sha and when it was written,
            # so the log answers "did *this* run post anything" without a second
            # API call from the reader.
            print(
                f"review-gate: already {conclusion} at {head} "
                f"(check id {current.get('id')}, updated {current.get('updated_at')})"
            )
            return
        patched = api(
            f"/check-runs/{current.get('id')}",
            method="PATCH",
            data={"output": output},
        )
        verify_posted(
            head,
            conclusion,
            patched,
            require_id=require_id,
            previous_id=current.get("id"),
        )
        print(f"review-gate: {head[:7]} refreshed — {detail}")
        return
    posted = api(
        "/check-runs",
        method="POST",
        data={
            "name": CHECK_NAME,
            "head_sha": head,
            "status": "completed",
            "conclusion": conclusion,
            "output": output,
        },
    )
    verify_posted(head, conclusion, posted, require_id=require_id)
    print(f"review-gate: {head[:7]} {conclusion} — {detail}")


def verify_posted(
    head: str,
    conclusion: str,
    response: object = None,
    *,
    require_id: bool = True,
    previous_id: object = None,
) -> None:
    """`#215`: a POST that the API accepted is not a check the head carries.

    Re-read the head and fail the run when the conclusion this run decided is
    not the one the head now shows. Before this, a dispatch could exit 0 having
    posted nothing, and the only way to tell was to query the API by hand.

    A write response without an `id` cannot name what it wrote, so nothing below
    can verify it; the run is red instead of reporting a success it did not
    check. `require_id` is the only way past that, and it exists for a test
    double that models a write as `{}`: no production caller passes it, so a
    live dispatch cannot reach a success-without-verification branch.

    Two reads, both bounded: `filter=latest` for the common case, and the
    all-runs list when the newest row is not this write (`#631`). The list read
    keeps the id binding valid when two dispatches publish for one head.
    """
    if require_id and (not isinstance(response, dict) or not response.get("id")):
        print(
            f"::error title=review-gate::the write for {head} returned no check id, "
            "so the run cannot verify what it posted"
        )
        sys.exit(1)
    written = response.get("id") if isinstance(response, dict) else None
    # A PATCH answers with the row it updated; a run that already existed keeps
    # its own id, which need not be the one the write response echoes (`#607`
    # test doubles model exactly that). Either id is the row this run wrote.
    expected = {value for value in (written, previous_id) if value is not None}
    seen: list[str] = []
    for attempt in range(1, VERIFY_READBACK_ATTEMPTS + 1):
        posted = latest_check(head)
        if (
            posted is not None
            and posted.get("conclusion") == conclusion
            and (not expected or posted.get("id") in expected)
        ):
            print(
                f"review-gate: posted {conclusion} at {head} "
                f"(check id {posted.get('id')}, updated {posted.get('updated_at')})"
            )
            return
        # `#631`: the newest row may belong to a concurrent dispatch for the same
        # head (`review-gate.yml` runs a cron pass beside a per-PR pass, so two
        # dispatches can overlap). The newest row cannot show this dispatch's id;
        # the all-runs list can. Without this read, the dispatch that wrote the
        # *older* of two identical successes exits 1 on a head that is green.
        match = None
        if expected:
            for row in posted_checks(head):
                if row.get("conclusion") == conclusion and row.get("id") in expected:
                    match = row
                    break
        if match is not None:
            print(
                f"review-gate: posted {conclusion} at {head} "
                f"(check id {match.get('id')}, updated {match.get('updated_at')})"
            )
            return
        seen.append(
            "none"
            if posted is None
            else f"{posted.get('id')}/{posted.get('conclusion')}"
        )
        if attempt < VERIFY_READBACK_ATTEMPTS:
            # `#631`: `filter=latest` is eventually consistent. `#616` posted at
            # 14:30:05 and read back the 11:20:26 failure in the same second, so
            # a single read reports "not posted" for a run that is posted.
            time.sleep(VERIFY_READBACK_INTERVAL_SECONDS)
    print(
        f"::error title=review-gate::no check posted for {head} "
        f"(expected {conclusion} with id {written}"
        f"{'' if previous_id is None else f' or previous id {previous_id}'}, "
        f"read {', '.join(seen[:3])} over {len(seen)} attempts)"
    )
    sys.exit(1)


def main() -> None:
    policy = load_policy()
    reviewer = reviewer_login(policy)
    payload = event()
    dismissed = dismissed_ids(payload)
    numbers = pull_numbers(payload)
    if not numbers:
        print("review-gate: no open pull requests")
        return
    failures = 0
    for number in numbers:
        try:
            pull = api(f"/pulls/{number}")
            if pull.get("draft") is True:
                print(f"review-gate: #{number} is a draft; skipped")
                continue
            reviews = api(f"/pulls/{number}/reviews?per_page=100")
            ok, detail = evaluate(
                pull, reviewer, policy.get("writers"), dismissed, reviews
            )
            publish_check(
                pull,
                ok,
                detail,
                review_fingerprint(reviews, dismissed),
                readback=True,
            )
        except RuntimeError as error:
            failures += 1
            print(f"review-gate: #{number} ERROR — {error}")
    if failures:
        sys.exit(1)


if __name__ == "__main__":
    main()
