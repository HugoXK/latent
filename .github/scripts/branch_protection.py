#!/usr/bin/env python3
"""Report the required status checks that gate `main` (#351).

`dependency-review` runs in its own workflow, so it never reaches `ci-ok.needs`; a
required status check is the only place the requirement can live.

Two mechanisms can hold such a set, and both apply at once: the classic branch
protection and every active ruleset with a `required_status_checks` rule. `--check`
reads both and compares the union against `REQUIRED_CONTEXTS`; it never reads one
source and calls it the truth.

A 404 from the classic endpoint is ambiguous: GitHub answers it both when the
setting is absent and when the token cannot read it (a reviewer token gets 404 where
an admin token gets 200 on this repository). `--check` therefore returns 2 with
"unreadable" rather than reporting an absence it cannot prove. Run it by hand with
an admin token; CI never calls it.

The write is out of scope in this change: `--apply` refuses (rc 3) and names where
the set lives, because changing what may merge is a decision, not a script side
effect.

    python3 .github/scripts/branch_protection.py --check
"""

from __future__ import annotations

import json
import os
import sys
import urllib.error
import urllib.request
from typing import Any

API = os.environ.get("GITHUB_API_URL", "https://api.github.com")
REPO = os.environ.get("GITHUB_REPOSITORY", "HugoXK/latent")
TOKEN = os.environ.get("GITHUB_TOKEN", "")
BRANCH = "main"
PROTECTION = f"/branches/{BRANCH}/protection"
RULES = f"/rules/branches/{BRANCH}"
REQUIRED_CONTEXTS: tuple[str, ...] = (
    "ci-ok",
    "pr-lint",
    "review-gate",
    "dependency-review",
)


class ApiError(RuntimeError):
    """A non-2xx answer, carrying the status so a 404 can be reported honestly."""

    def __init__(self, status: int, path: str, body: str) -> None:
        super().__init__(f"GitHub API {status} {path}: {body}")
        self.status = status
        self.path = path
        self.body = body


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
            "User-Agent": "latent-branch-protection",
        },
    )
    try:
        with urllib.request.urlopen(request, timeout=30) as response:
            raw = response.read().decode()
            return json.loads(raw) if raw else {}
    except urllib.error.HTTPError as exc:
        body = exc.read().decode(errors="replace")[:300]
        raise ApiError(exc.code, path, body) from exc


def contexts_of(payload: Any) -> list[str]:
    """The required contexts, from `contexts` or the app-bound `checks` list."""
    if not isinstance(payload, dict):
        return []
    contexts = payload.get("contexts")
    if isinstance(contexts, list) and all(isinstance(name, str) for name in contexts):
        return list(contexts)
    checks = payload.get("checks")
    if isinstance(checks, list):
        return [
            entry["context"]
            for entry in checks
            if isinstance(entry, dict) and isinstance(entry.get("context"), str)
        ]
    return []


def classic_read() -> tuple[list[str] | None, str]:
    """The classic required set, or `None` when the read cannot prove it."""
    try:
        payload = api(PROTECTION)
    except ApiError as exc:
        if exc.status == 404:
            return None, (
                "404 — GitHub answers this both when the setting is absent and when "
                "the token cannot read it, so absence cannot be concluded"
            )
        return None, f"HTTP {exc.status}"
    section = payload.get("required_status_checks") if isinstance(payload, dict) else None
    return contexts_of(section), "ok"


def ruleset_reads(rules: Any) -> list[tuple[int | None, list[str]]]:
    """Every required-status-check rule `main` receives, with its ruleset id."""
    if not isinstance(rules, list):
        return []
    reads: list[tuple[int | None, list[str]]] = []
    for rule in rules:
        if not isinstance(rule, dict) or rule.get("type") != "required_status_checks":
            continue
        parameters = rule.get("parameters")
        entries = (
            parameters.get("required_status_checks")
            if isinstance(parameters, dict)
            else None
        )
        if not isinstance(entries, list):
            entries = []
        contexts = [
            entry["context"]
            for entry in entries
            if isinstance(entry, dict) and isinstance(entry.get("context"), str)
        ]
        ruleset_id = rule.get("ruleset_id")
        reads.append((ruleset_id if isinstance(ruleset_id, int) else None, contexts))
    return reads


def read_live() -> tuple[
    list[str] | None,
    str,
    list[tuple[int | None, list[str]]] | None,
    str,
]:
    """(classic contexts or None, classic note, ruleset reads or None, rules note).

    A 404 from the rules endpoint is *not* "this branch has no rules": GitHub gives
    the same 404 for "no such endpoint" and for "your token cannot see it", and the
    previous version folded it into `[]`, which is the value a readable branch with
    no rule also produces. That made `check()` print `ok` from a source it never
    read -- the exact asymmetry ADR 0075 consequence 1 names. Unreadable now stays
    unreadable, and the note keeps the status so the message says which answer it
    got.
    """
    classic, classic_note = classic_read()
    try:
        rules = api(RULES)
    except ApiError as exc:
        return classic, classic_note, None, f"HTTP {exc.status}"
    return classic, classic_note, ruleset_reads(rules), ""


def check() -> int:
    classic, note, rulesets, rules_note = read_live()
    if classic is None:
        print(f"classic branch protection: unreadable ({note})")
        print("cannot verify the required set; re-run with a token that can read it")
        return 2
    if rulesets is None:
        print(f"rules that apply to {BRANCH}: unreadable ({rules_note})")
        print("cannot verify the required set; re-run with a token that can read it")
        return 2
    print(f"classic branch protection: {len(classic)} required context(s)")
    for ruleset_id, contexts in rulesets:
        print(f"ruleset {ruleset_id}: {len(contexts)} required context(s)")
    merged = list(classic)
    for _, contexts in rulesets:
        merged.extend(contexts)
    present = set(merged)
    missing = [name for name in REQUIRED_CONTEXTS if name not in present]
    if missing:
        for name in missing:
            print(f"missing required context: {name}")
        return 1
    print(
        f"branch-protection: ok ({len(present)} contexts across "
        f"{1 + len(rulesets)} source(s))"
    )
    return 0


def apply() -> int:
    classic, note, rulesets, rules_note = read_live()
    where = []
    if classic is None:
        where.append(f"the classic setting (unreadable: {note})")
    else:
        where.append("the classic branch-protection setting")
    if rulesets is None:
        where.append(f"the rules that apply to {BRANCH} (unreadable: {rules_note})")
    for ruleset_id, _ in rulesets or []:
        where.append(f"ruleset {ruleset_id}")
    print(
        "the required set lives in "
        + " and ".join(where)
        + "; this change reads it and does not write it (see ADR 0075): changing what "
        "may merge is a decision, not a script side effect",
        file=sys.stderr,
    )
    return 3


def main(argv: list[str] | None = None) -> int:
    args = sys.argv[1:] if argv is None else argv
    if args == ["--check"]:
        return check()
    if args == ["--apply"]:
        return apply()
    print("usage: branch_protection.py --check|--apply", file=sys.stderr)
    return 2


if __name__ == "__main__":
    sys.exit(main())
