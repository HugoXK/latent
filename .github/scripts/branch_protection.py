#!/usr/bin/env python3
"""Require `dependency-review` on `main`'s branch protection (#351).

`dependency-review` runs in its own workflow, so it never reaches
`ci-ok.needs`; a required status check is the only place the requirement can
live. `--check` compares the live contexts with the expected set and names what
is missing. `--apply` PATCHes the union, so it is idempotent and removes no
existing context. Run it by hand with an admin token; CI never calls it.

    python3 .github/scripts/branch_protection.py --check
    python3 .github/scripts/branch_protection.py --apply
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
PROTECTION = f"/branches/{BRANCH}/protection/required_status_checks"
# Order is irrelevant: `--check` compares sets and `--apply` takes the union.
REQUIRED_CONTEXTS: tuple[str, ...] = (
    "ci-ok",
    "pr-lint",
    "review-gate",
    "dependency-review",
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
            "User-Agent": "latent-branch-protection",
        },
    )
    try:
        with urllib.request.urlopen(request, timeout=30) as response:
            raw = response.read().decode()
            return json.loads(raw) if raw else {}
    except urllib.error.HTTPError as exc:
        body = exc.read().decode(errors="replace")[:300]
        raise RuntimeError(f"GitHub API {exc.code} {path}: {body}") from exc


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


def app_bound_checks(payload: Any) -> list[dict[str, Any]] | None:
    """The `checks` list when every entry carries a context and an app id.

    A required check that an App reports is stored app-bound; sending the bare
    `contexts` shape against such a set is answered with HTTP 500 (#351), so the
    write has to keep the shape the read returned.
    """
    checks = payload.get("checks") if isinstance(payload, dict) else None
    if not isinstance(checks, list) or not checks:
        return None
    entries = [
        {"context": entry["context"], "app_id": entry["app_id"]}
        for entry in checks
        if isinstance(entry, dict)
        and isinstance(entry.get("context"), str)
        and isinstance(entry.get("app_id"), int)
    ]
    return entries if len(entries) == len(checks) else None


def missing_contexts(contexts: list[str]) -> list[str]:
    present = set(contexts)
    return [name for name in REQUIRED_CONTEXTS if name not in present]


def patch_body(payload: Any, missing: list[str]) -> dict[str, Any]:
    """Union the missing contexts into the shape the current protection uses."""
    strict = bool(payload.get("strict", False)) if isinstance(payload, dict) else False
    checks = app_bound_checks(payload)
    if checks is not None:
        app_ids = {entry["app_id"] for entry in checks}
        if len(app_ids) == 1:  # a new context joins the App that owns the others
            app_id = app_ids.pop()
            return {
                "strict": strict,
                "checks": checks + [{"context": name, "app_id": app_id} for name in missing],
            }
    return {"strict": strict, "contexts": contexts_of(payload) + missing}


def check() -> int:
    contexts = contexts_of(api(PROTECTION))
    missing = missing_contexts(contexts)
    if missing:
        for name in missing:
            print(f"missing required context: {name}")
        return 1
    print(f"branch-protection: ok ({len(contexts)} contexts)")
    return 0


def apply() -> int:
    payload = api(PROTECTION)
    contexts = contexts_of(payload)
    missing = missing_contexts(contexts)
    if not missing:
        print(f"branch-protection: ok ({len(contexts)} contexts); nothing to apply")
        return 0
    union = contexts + missing
    api(PROTECTION, "PATCH", patch_body(payload, missing))
    for name in missing:
        print(f"added required context: {name}")
    print(f"branch-protection: ok ({len(union)} contexts)")
    return 0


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
