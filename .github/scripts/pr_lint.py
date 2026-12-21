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

import base64, binascii, hashlib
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
# #663: once the base policy carries `ownerApprovalNonce`, the owner-authored
# comment is no longer the signature. The key mints a nonce over the repository,
# the head, the pull request and a monotonic counter; only the private key can
# produce it, and the gate reads the public key from the base.
OWNER_NONCE_ALGORITHM = "RSASSA-PKCS1-v1_5-SHA-256"
OWNER_NONCE_LINE_RE = re.compile(
    r"(?im)^\s*Owner-approval-nonce:\s*v1\s+keyId=(?P<key_id>[A-Za-z0-9._-]+)\s+"
    r"head=(?P<head>[0-9a-f]{40})\s+pr=(?P<pr>[0-9]+)\s+"
    r"counter=(?P<counter>[0-9]+)\s+sig=(?P<sig>[A-Za-z0-9_-]+)\s*$"
)
OWNER_NONCE_KEY_ID_RE = re.compile(r"[A-Za-z0-9._-]+")
OWNER_NONCE_COMMENT_PAGES = 30
SHA256_DIGEST_INFO_PREFIX = bytes.fromhex(
    "3031300d060960864801650304020105000420"
)


def policy_document(base: str) -> dict[str, Any] | None:
    """The policy at the base commit, or None when it is absent or unreadable.

    A pull request must not be able to widen its own gate, so this always reads
    the base copy. A missing or undecodable policy is absence, not an approval.
    """
    try:
        document = api(f"/contents/{POLICY_PATH}?ref={base}")
    except NotFound:
        return None
    encoded = str(document.get("content") or "").replace("\n", "")
    try:
        policy = json.loads(base64.b64decode(encoded).decode())
    except (ValueError, TypeError, binascii.Error):
        return None
    return policy if isinstance(policy, dict) else None


def owner_logins(base: str) -> list[str]:
    """The accounts that may write an owner approval, read from the base branch.

    `writers` in the policy is the list of logins allowed to sign; the bot seats in
    it are reviewers, and an approval written by a reviewer of the change it signs
    is not a second seat (#552 review). The policy is read at the base commit for
    the same reason the gate reads it there: a pull request must not be able to
    widen its own gate.
    """
    policy = policy_document(base)
    if policy is None:
        return []
    writers = policy.get("writers") or []
    return [str(login) for login in writers if not BOT_LOGIN_RE.search(str(login))]


def _b64url_decode(value: str) -> bytes:
    return base64.urlsafe_b64decode(value + "=" * (-len(value) % 4))


def _b64url_int(value: str) -> int:
    return int.from_bytes(_b64url_decode(value), "big")


def owner_nonce_policy(base: str) -> tuple[dict[str, Any] | None, str | None]:
    """The configured owner-approval verification key, and any policy error.

    No `ownerApprovalNonce` entry means the interim login rule still applies. Once
    the entry exists it must be complete: a broken key configuration fails closed
    rather than silently falling back to the weaker rule it replaces.
    """
    policy = policy_document(base)
    if policy is None or "ownerApprovalNonce" not in policy:
        return None, None
    raw = policy.get("ownerApprovalNonce")
    malformed = (
        f"the ownerApprovalNonce entry in {POLICY_PATH} on the base branch is "
        "malformed; the gate cannot verify a signed approval"
    )
    if not isinstance(raw, dict):
        return None, malformed
    if raw.get("algorithm") != OWNER_NONCE_ALGORITHM:
        return None, malformed
    key_id = raw.get("keyId")
    public = raw.get("publicKey")
    if not isinstance(key_id, str) or OWNER_NONCE_KEY_ID_RE.fullmatch(key_id) is None:
        return None, malformed
    if not isinstance(public, dict) or public.get("kty") != "RSA":
        return None, malformed
    try:
        modulus = _b64url_int(str(public.get("n") or ""))
        exponent = _b64url_int(str(public.get("e") or ""))
    except (ValueError, TypeError, binascii.Error):
        return None, malformed
    if modulus.bit_length() < 2048 or exponent < 3 or exponent % 2 == 0:
        return None, malformed
    return {"keyId": key_id, "modulus": modulus, "exponent": exponent}, None


def _owner_nonce_message(head: str, pr_number: int, counter: int) -> bytes:
    return (
        "latent-owner-approval-nonce-v1\n"
        f"repo={REPO}\nhead={head}\npr={pr_number}\ncounter={counter}\n"
    ).encode()


def _owner_nonce_verifies(
    config: dict[str, Any],
    head: str,
    pr_number: int,
    counter: int,
    signature_text: str,
) -> bool:
    try:
        signature = _b64url_decode(signature_text)
    except (ValueError, TypeError, binascii.Error):
        return False
    size = (config["modulus"].bit_length() + 7) // 8
    if len(signature) != size:
        return False
    signer = int.from_bytes(signature, "big")
    if signer >= config["modulus"]:
        return False
    digest_info = SHA256_DIGEST_INFO_PREFIX + hashlib.sha256(
        _owner_nonce_message(head, pr_number, counter)
    ).digest()
    if size < len(digest_info) + 11:
        return False
    expected = (
        b"\x00\x01"
        + b"\xff" * (size - len(digest_info) - 3)
        + b"\x00"
        + digest_info
    )
    recovered = pow(signer, config["exponent"], config["modulus"]).to_bytes(
        size, "big"
    )
    return recovered == expected


def owner_nonce_comments(number: int) -> list[dict[str, Any]] | None:
    """Every comment on the pull request, or None when the cap is reached."""
    comments: list[dict[str, Any]] = []
    for page in range(1, OWNER_NONCE_COMMENT_PAGES + 1):
        batch = api(f"/issues/{number}/comments?per_page=100&page={page}")
        if not isinstance(batch, list):
            return None
        comments.extend(batch)
        if len(batch) < 100:
            return comments
    return None


def signed_owner_nonce_comments(
    comments: list[dict[str, Any]], config: dict[str, Any], pr_number: int
) -> list[tuple[str, int, str, int]]:
    """Every valid signed approval as (signature, counter, head, comment id).

    Unlike `valid_owner_nonces`, this keeps one entry per signed comment. The
    cited id must be one of these comments, not merely a comment that shares an
    id with the comment whose signature was fetched separately.
    """
    approvals: list[tuple[str, int, str, int]] = []
    for comment in comments:
        text = str(comment.get("body") or "")
        matches = list(OWNER_NONCE_LINE_RE.finditer(text))
        if len(matches) != 1:
            continue
        match = matches[0]
        if match.group("key_id") != config["keyId"]:
            continue
        head = match.group("head")
        try:
            pr_number_in_nonce = int(match.group("pr"))
            counter = int(match.group("counter"))
            comment_id = int(comment.get("id") or 0)
        except (TypeError, ValueError):
            continue
        if pr_number_in_nonce != pr_number:
            continue
        if not _owner_nonce_verifies(
            config, head, pr_number_in_nonce, counter, match.group("sig")
        ):
            continue
        approvals.append((match.group("sig"), counter, head, comment_id))
    return approvals


def valid_owner_nonces(
    comments: list[dict[str, Any]], config: dict[str, Any], pr_number: int
) -> list[tuple[int, str]]:
    """The (counter, head) pairs of every valid signed approval on the PR.

    A comment carrying two nonce lines is ambiguous and contributes nothing. The
    signature is deduplicated: copying the same approval post does not create a
    second use of its counter.
    """
    approvals: dict[str, tuple[int, str]] = {}
    for signature, counter, head, _comment_id in signed_owner_nonce_comments(
        comments, config, pr_number
    ):
        approvals.setdefault(signature, (counter, head))
    return list(approvals.values())


def owner_approval_error(
    body: str, head_sha: str, base: str, pr_number: int | None = None
) -> str | None:
    """The `- Owner approval:` line must name the head sha, not just have a shape (#552).

    #663: when the base policy configures `ownerApprovalNonce`, the login rule is
    replaced by a signed nonce over (repository, head, pull request, counter). The
    cited approval comment must be on this pull request, the nonce must verify
    against the configured public key, and its counter must be the newest and
    unique among the valid signed approvals on the PR. Without that entry the
    interim login rule remains in force.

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
    config, config_error = owner_nonce_policy(base)
    if config_error is not None:
        return config_error
    if not head_sha:
        if config is None:
            return None
        return (
            "the signed owner approval cannot be verified without the head sha; "
            "a new commit voids the approval it gave"
        )
    comment_id = match.group(1)
    try:
        comment = api(f"/issues/comments/{comment_id}")
    except NotFound:
        return (
            f"the owner approval comment {comment_id} does not exist; "
            "quote the id of a comment that names the head sha"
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
    if config is not None:
        number = pr_number
        if number is None:
            try:
                number = int(PR)
            except (TypeError, ValueError):
                return (
                    "the signed owner approval cannot be verified without the "
                    "pull request number"
                )
        text = str(comment.get("body") or "")
        nonces = list(OWNER_NONCE_LINE_RE.finditer(text))
        if not nonces:
            return (
                f"the owner approval comment {comment_id} does not carry a signed "
                "nonce; an owner-authored comment is no longer a signature"
            )
        if len(nonces) > 1:
            return (
                f"the owner approval comment {comment_id} carries more than one "
                "signed nonce; which approval it gives is ambiguous"
            )
        nonce = nonces[0]
        if nonce.group("key_id") != config["keyId"]:
            return (
                f"the owner approval comment {comment_id} names keyId "
                f"{nonce.group('key_id')}, but the base policy configures "
                f"{config['keyId']}; a retired or unknown key cannot sign"
            )
        signed_head = nonce.group("head")
        signed_pr = int(nonce.group("pr"))
        counter = int(nonce.group("counter"))
        if signed_head != head_sha:
            return (
                f"the owner approval comment {comment_id} is bound to head "
                f"{signed_head}, not the current head {head_sha}; any new commit "
                "voids the approval it gave"
            )
        if signed_pr != number:
            return (
                f"the owner approval comment {comment_id} is bound to pull request "
                f"#{signed_pr}, not #{number}"
            )
        if counter < 1:
            return (
                f"the owner approval comment {comment_id} has counter {counter}; "
                "the counter must be a positive integer"
            )
        if not _owner_nonce_verifies(
            config, signed_head, signed_pr, counter, nonce.group("sig")
        ):
            return (
                f"the owner approval comment {comment_id} does not verify against "
                f"the configured owner approval key {config['keyId']}"
            )
        comments = owner_nonce_comments(number)
        if comments is None:
            return (
                "the pull request has too many comments to verify the signed "
                "approval counter; the gate fails closed"
            )
        if not any(int(item.get("id") or 0) == int(comment_id) for item in comments):
            return (
                f"the owner approval comment {comment_id} is not a comment on this "
                "pull request; the signed approval must be posted on the PR it approves"
            )
        approvals = valid_owner_nonces(comments, config, number)
        if not approvals:
            return (
                f"the owner approval comment {comment_id} is not among the signed "
                "approvals on this pull request; the gate cannot verify its counter"
            )
        signed_comments = signed_owner_nonce_comments(comments, config, number)
        if not any(entry[3] == int(comment_id) for entry in signed_comments):
            return (
                f"the owner approval comment {comment_id} is not among the signed "
                "approvals on this pull request; the gate cannot verify its counter"
            )
        newest = max(entry[0] for entry in approvals)
        if counter < newest:
            return (
                f"the owner approval comment {comment_id} is stale: its counter is "
                f"{counter}, but a newer signed approval for this pull request has "
                f"counter {newest}; cite the newest approval"
            )
        if sum(1 for entry in approvals if entry[0] == counter) > 1:
            return (
                f"the owner approval comment {comment_id} reuses counter {counter}; "
                "another signed approval binds a different head with the same "
                "counter. The counter must increase monotonically"
            )
        return None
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
            number,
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
