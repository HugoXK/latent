"""Publish the `ci-ok-published` check from the default branch.

A pull request can edit its own `ci.yml` and weaken the in-workflow aggregate.
This publisher runs from a `workflow_run` on the default branch, reads the jobs of
the triggering run, and publishes `ci-ok-published` on the pull request head only when the
exact required job set succeeded.

It updates an existing `ci-ok-published` check run when one is present so the context is not
duplicated; it creates one when the pull request removed the aggregate.
"""

from __future__ import annotations

import base64
import json
import os
import re
import sys
import urllib.error
import urllib.request
from typing import Any, Callable
from urllib.parse import quote

API = os.environ.get("GITHUB_API_URL", "https://api.github.com").rstrip("/")
REPO = os.environ.get("GITHUB_REPOSITORY", "")
TOKEN = os.environ.get("GITHUB_TOKEN") or os.environ.get("GH_TOKEN") or ""
CHECK_NAME = "ci-ok-published"
REQUIRED_JOBS = ("spec", "node", "gate-tests")
# #271: `ci-ok` also aggregates `codeql-required`, and so must the publisher.
# `REQUIRED_JOBS` is the three-job default the frozen base copy of
# `test_ci_ok_publish.py` pins (`test_the_exact_success_set_passes`), and
# `ALL_REQUIRED_JOBS` is the set the publisher judges the run against
# (`test_ci_ok_publish_published_jobs.py` keeps both equal to `ci-ok.needs`).
# Folding the fourth job into `REQUIRED_JOBS` turns the frozen three-job success
# set red, and changing a frozen base test needs a corrections registration and an
# ADR — a T2 change, not a T1 card. The split is therefore the settled shape.
ALL_REQUIRED_JOBS = REQUIRED_JOBS + ("codeql-required",)
TRUSTED_WORKFLOW_PATH = ".github/workflows/ci.yml"


def api_abs(url: str, method: str = "GET", data: dict[str, Any] | None = None) -> Any:
    """Call an absolute API path (used for other repositories' tags, #125)."""
    if not TOKEN:
        raise RuntimeError("GITHUB_TOKEN is required")
    request = urllib.request.Request(
        f"{API}{url}",
        method=method,
        data=json.dumps(data).encode() if data is not None else None,
        headers={
            "Authorization": f"Bearer {TOKEN}",
            "Accept": "application/vnd.github+json",
            "X-GitHub-Api-Version": "2022-11-28",
            "Content-Type": "application/json",
            "User-Agent": "latent-ci-ok",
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
    return api_abs(f"/repos/{REPO}{path}", method=method, data=data)


def evaluate_jobs(
    jobs: list[dict[str, Any]], required: tuple[str, ...] = REQUIRED_JOBS
) -> tuple[bool, str]:
    """The exact required job set must be present once and all must have succeeded."""
    by_name: dict[str, list[str]] = {}
    for job in jobs:
        name = str(job.get("name") or "")
        conclusion = str(job.get("conclusion") or job.get("status") or "unknown")
        by_name.setdefault(name, []).append(conclusion)

    issues: list[str] = []
    for name in required:
        conclusions = by_name.get(name)
        if not conclusions:
            issues.append(f"{name}: missing")
            continue
        if len(conclusions) != 1:
            issues.append(f"{name}: appears {len(conclusions)} times")
            continue
        if conclusions[0] != "success":
            issues.append(f"{name}: {conclusions[0]}")
    if issues:
        return False, "; ".join(issues)
    return True, ", ".join(required) + " all succeeded"


SHA_RE = re.compile(r"^[0-9a-f]{40}$")
USES_RE = re.compile(r"^(\s*)(-\s*)?uses:\s*(\S+)\s*(?:#.*)?$")
BLOCK_HEADER_RE = re.compile(r"[|>](?:[+-]?\d*|\d*[+-]?)\s*(?:#.*)?$")


def make_tag_resolver(
    fetch: Callable[[str], Any],
) -> Callable[[str, str], str]:
    """Resolve `owner/repo[/path]@tag` to the commit the tag points at.

    A 40-hex ref proves immutability, not provenance: any commit in the same
    action repository passes `evaluate_ref_only()` on shape alone. Resolution
    therefore goes through the API:

        GET /repos/{owner}/{repo}/git/ref/tags/{tag}
        -> .object; when .type == "tag" (an annotated tag), one more hop:
        GET /repos/{owner}/{repo}/git/tags/{object.sha}
        -> .object.sha must be the commit

    Only `.object.type == "commit"` with a 40-hex SHA is accepted; a light tag
    resolves in one call, an annotated tag in two, and the tag object's own SHA
    is never accepted as a pin. `fetch` is injected so the tests can run offline
    and every failure (HTTP error, unknown tag, wrong type) raises, which the
    caller treats as fail-closed. Results are cached per run.
    """
    cache: dict[tuple[str, str], str] = {}

    def resolve(action: str, tag: str) -> str:
        key = (action, tag)
        if key in cache:
            return cache[key]
        parts = action.split("/")
        if len(parts) < 2 or not parts[0] or not parts[1]:
            raise RuntimeError(f"{action} is not an owner/repo reference")
        owner, repo = parts[0], parts[1]
        ref = fetch(f"/repos/{owner}/{repo}/git/ref/tags/{quote(tag, safe='')}")
        obj = (ref or {}).get("object") or {}
        if obj.get("type") == "tag":
            annotated = fetch(f"/repos/{owner}/{repo}/git/tags/{obj.get('sha')}")
            obj = (annotated or {}).get("object") or {}
        sha = str(obj.get("sha") or "")
        if obj.get("type") != "commit" or not SHA_RE.match(sha):
            raise RuntimeError(f"{action}@{tag} does not resolve to a commit")
        cache[key] = sha
        return sha

    return resolve


def _indent(line: str) -> int:
    return len(line) - len(line.lstrip(" "))


def _inside_block_scalar(lines: list[str], index: int) -> bool:
    """True when the line is body text of a `|`/`>` block scalar.

    A `uses:`-shaped line inside a `run: |` block is shell text, not an action
    reference. The nearest preceding non-blank line with a smaller indent is the
    block header; if it ends in `|` or `>` (with optional chomping/indent
    indicators), the current line belongs to that scalar.
    """
    indent = _indent(lines[index].rstrip())
    for above in range(index - 1, -1, -1):
        candidate = lines[above]
        if not candidate.strip():
            continue
        if _indent(candidate.rstrip()) < indent:
            return bool(BLOCK_HEADER_RE.search(candidate.strip()))
    return False


def ci_tokens(text: str) -> list[tuple[str, str, str]]:
    """Normalise a ci.yml file to comparable tokens.

    A `uses:` line becomes ("uses", indent, "owner/repo/path@kind"), where kind is
    "sha" for a 40-hex ref and "tag" for anything else. Every other line keeps its
    raw content, so any trigger, permission, job, step or command change is a
    token difference. A `uses:`-shaped line inside a `|`/`>` block scalar is body
    text (for example a `run: |` command), not an action reference.
    """
    tokens: list[tuple[str, str, str]] = []
    lines = text.splitlines()
    for index, raw in enumerate(lines):
        line = raw.rstrip()
        if _inside_block_scalar(lines, index):
            tokens.append(("line", "", line))
            continue
        match = USES_RE.match(line)
        if match:
            indent = match.group(1)
            ref = match.group(3)
            action, _, ref_value = ref.rpartition("@")
            kind = "sha" if SHA_RE.match(ref_value) else "tag"
            tokens.append(("uses", indent, f"{action}@{kind}:{ref_value}"))
        else:
            tokens.append(("line", "", line))
    return tokens


def evaluate_ref_only(
    base_text: str,
    head_text: str,
    resolve_pin: Callable[[str, str], str] | None = None,
) -> tuple[bool, str]:
    """Accept only a tag -> commit SHA change on an unchanged `uses:` line.

    This is deliberately not a workflow exemption: it accepts exactly one shape,
    because a moving tag is a supply-chain risk while its immutable commit is not.
    Every other difference keeps the bootstrap rejection, and an unprovable diff
    fails closed.

    A 40-hex ref proves the pin is immutable, not that it is the commit the tag
    points at (#125): any commit in the same action repository has the same shape.
    When `resolve_pin` is given (the publisher always passes one), every accepted
    pin is resolved through `GET /repos/{owner}/{repo}/git/ref/tags/{tag}` — one
    `git/tags/<sha>` hop for an annotated tag — and must equal the pinned commit.
    A mismatch, an unknown tag or any API failure rejects the run; the offline
    parser without a resolver keeps its old shape-only contract for the tests.
    """
    base_tokens = ci_tokens(base_text)
    head_tokens = ci_tokens(head_text)
    if len(base_tokens) != len(head_tokens):
        return (
            False,
            f"ci.yml line count changed from {len(base_tokens)} to {len(head_tokens)}",
        )
    changed = 0
    pins: list[tuple[str, str, str]] = []
    for index, (base_token, head_token) in enumerate(
        zip(base_tokens, head_tokens), start=1
    ):
        if base_token == head_token:
            continue
        if base_token[0] == "uses" and head_token[0] == "uses":
            if base_token[1] == head_token[1]:
                base_action, _, base_ref = base_token[2].rpartition("@")
                head_action, _, head_ref = head_token[2].rpartition("@")
                base_kind, _, base_tag = base_ref.partition(":")
                head_kind, _, head_pin = head_ref.partition(":")
                if (
                    base_action == head_action
                    and base_kind == "tag"
                    and head_kind == "sha"
                ):
                    changed += 1
                    pins.append((base_action, base_tag, head_pin))
                    continue
        return (
            False,
            f"ci.yml differs beyond a ref-only pin at line {index} "
            f"({base_token[2]!r} -> {head_token[2]!r})",
        )
    if changed == 0:
        differing = [
            str(index)
            for index, (base_token, head_token) in enumerate(
                zip(base_tokens, head_tokens), start=1
            )
            if base_token != head_token
        ]
        where = ", ".join(differing[:8]) or "unknown"
        return (
            False,
            f"ci.yml changed at line(s) {where} but the change is not a uses: "
            "tag -> commit SHA pin",
        )
    if resolve_pin is not None:
        for action, tag, pinned in pins:
            try:
                resolved = resolve_pin(action, tag)
            except Exception as error:  # noqa: BLE001 - any failure means block
                return (
                    False,
                    f"cannot resolve {action}@{tag} for pin {pinned}: {error}",
                )
            if resolved != pinned:
                return (
                    False,
                    f"{action}@{tag} resolves to {resolved}, but ci.yml pins {pinned}",
                )
    return True, f"ci.yml differs only by {changed} uses: ref pin(s) (tag -> commit SHA)"


def evaluate_run(
    facts: dict[str, Any],
    resolve_pin: Callable[[str, str], str] | None = None,
) -> tuple[bool, str]:
    """The triggering run must be the trusted ci workflow on this head.

    `workflow_run` matches a workflow by *name* and exposes no content hash, so a
    pull request that edits `ci.yml` or adds another workflow called `ci` would
    otherwise be published. The publisher requires the trusted path and workflow
    id, the same repository, and an unchanged `ci.yml` blob at the head SHA.
    """
    issues: list[str] = []
    if facts.get("run_path") != TRUSTED_WORKFLOW_PATH:
        issues.append(f"run path {facts.get('run_path')!r} is not {TRUSTED_WORKFLOW_PATH}")
    if facts.get("run_workflow_id") != facts.get("trusted_workflow_id"):
        issues.append("run workflow id is not the trusted ci workflow")
    if facts.get("run_event") != "pull_request":
        issues.append(f"run event {facts.get('run_event')!r} is not pull_request")
    if facts.get("run_head_sha") != facts.get("head_sha"):
        issues.append("run head SHA does not match the published head")
    if facts.get("run_head_repo") != facts.get("repo"):
        issues.append("run did not come from this repository")
    if facts.get("ci_blob_head") != facts.get("ci_blob_base"):
        head_text = facts.get("ci_text_head")
        base_text = facts.get("ci_text_base")
        if not isinstance(head_text, str) or not isinstance(base_text, str):
            issues.append(
                "ci.yml differs from the default branch and the contents are "
                "unavailable to prove a ref-only change"
            )
        else:
            ref_only, ref_detail = evaluate_ref_only(
                base_text, head_text, resolve_pin=resolve_pin
            )
            if not ref_only:
                issues.append(f"ci.yml differs from the default branch: {ref_detail}")
    if not facts.get("pr_open"):
        issues.append("no open pull request at the head SHA")
    elif facts.get("pr_base") != facts.get("default_branch"):
        issues.append(
            f"pull request base {facts.get('pr_base')!r} is not {facts.get('default_branch')!r}"
        )
    if facts.get("pr_head_sha") != facts.get("head_sha"):
        issues.append("pull request head SHA does not match the published head")
    if issues:
        return False, "; ".join(issues)
    return True, "triggered by the trusted ci workflow at this head"


def latest_check(head: str) -> dict[str, Any] | None:
    data = api(
        f"/commits/{head}/check-runs?check_name={CHECK_NAME}&filter=latest&per_page=100"
    )
    runs = data.get("check_runs", [])
    return runs[0] if runs else None


def publish(head: str, ok: bool, detail: str) -> None:
    conclusion = "success" if ok else "failure"
    output = {
        "title": f"ci-ok-published: {'PASS' if ok else 'BLOCKED'}",
        "summary": detail,
    }
    current = latest_check(head)
    if (
        current
        and current.get("status") == "completed"
        and current.get("conclusion") == conclusion
    ):
        if str((current.get("output") or {}).get("summary") or "") == detail:
            print(f"ci-ok-published: {head[:7]} already {conclusion}")
            return
        api(
            f"/check-runs/{current.get('id')}",
            method="PATCH",
            data={"output": output},
        )
        print(f"ci-ok: {head[:7]} refreshed — {detail}")
        return
    api(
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
    print(f"ci-ok: {head[:7]} {conclusion} — {detail}")


def blob_text(blob: Any) -> str | None:
    """Decode a contents-API file body; return None when it is unavailable."""
    content = (blob or {}).get("content")
    if not isinstance(content, str) or not content:
        return None
    try:
        return base64.b64decode(content).decode("utf-8")
    except (ValueError, UnicodeDecodeError):
        return None


def run_jobs(run_id: str) -> list[dict[str, Any]]:
    jobs: list[dict[str, Any]] = []
    page = 1
    total = 1
    while len(jobs) < total and page <= 20:
        data = api(f"/actions/runs/{run_id}/jobs?per_page=100&page={page}")
        batch = data.get("jobs", [])
        total = int(data.get("total_count") or len(batch))
        if not batch:
            break
        jobs.extend(batch)
        page += 1
    return jobs


def main() -> None:
    run_id = os.environ.get("RUN_ID", "")
    head = os.environ.get("HEAD_SHA", "")
    if not REPO or not run_id or not head:
        print("ci-ok: GITHUB_REPOSITORY, RUN_ID and HEAD_SHA are required")
        sys.exit(1)
    try:
        default_branch = str(
            api("").get("default_branch") or "main"
        )
        run = api(f"/actions/runs/{run_id}")
        trusted = api("/actions/workflows/ci.yml")
        head_blob = api(f"/contents/{TRUSTED_WORKFLOW_PATH}?ref={head}")
        base_blob = api(f"/contents/{TRUSTED_WORKFLOW_PATH}?ref={default_branch}")
        pulls = api(f"/commits/{head}/pulls?per_page=100")
        pull = next(
            (
                candidate
                for candidate in pulls
                if str(candidate.get("state", "")) == "open"
                and str(candidate.get("head", {}).get("sha", "")) == head
            ),
            {},
        )
        facts = {
            "repo": REPO,
            "head_sha": head,
            "default_branch": default_branch,
            "run_path": str(run.get("path") or ""),
            "run_workflow_id": run.get("workflow_id"),
            "trusted_workflow_id": trusted.get("id"),
            "run_event": str(run.get("event") or ""),
            "run_head_sha": str(run.get("head_sha") or ""),
            "run_head_repo": str(
                (run.get("head_repository") or {}).get("full_name") or ""
            ),
            "ci_blob_head": (head_blob or {}).get("sha"),
            "ci_blob_base": (base_blob or {}).get("sha"),
            "ci_text_head": blob_text(head_blob),
            "ci_text_base": blob_text(base_blob),
            "pr_open": bool(pull),
            "pr_base": str((pull.get("base") or {}).get("ref") or ""),
            "pr_head_sha": str((pull.get("head") or {}).get("sha") or ""),
        }
        # A pin is verified against its tag, not merely 40 hex (#125). The
        # resolver caches per run and raises on any API failure, so the publisher
        # fails closed rather than publishing an unproven pin.
        trust_ok, trust_detail = evaluate_run(
            facts, resolve_pin=make_tag_resolver(api_abs)
        )
        jobs_ok, jobs_detail = evaluate_jobs(run_jobs(run_id), required=ALL_REQUIRED_JOBS)
        ok = trust_ok and jobs_ok
        detail = trust_detail if not trust_ok else jobs_detail
        publish(head, ok, detail)
    except RuntimeError as error:
        print(f"ci-ok: ERROR — {error}")
        sys.exit(1)


if __name__ == "__main__":
    main()
