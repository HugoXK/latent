"""Load the review policy from a git ref, never from the working tree.

The author checks must apply the policy the PR is based on. A pull request
cannot widen its own admitted identities by editing the policy file at its tip
(#791). ``gate-tests.sh`` exports ``BASE_SHA``; a local caller can set
``REVIEW_POLICY_REF`` explicitly. With neither set this fails loudly instead of
falling back to the worktree.
"""

from __future__ import annotations

import json
import os
import subprocess
from pathlib import Path

POLICY_PATH_IN_REPO = ".github/agent/review-policy.json"
ROOT = Path(os.environ.get("REPO_ROOT") or Path(__file__).resolve().parents[2])


def _base_ref() -> str:
    ref = (os.environ.get("REVIEW_POLICY_REF") or os.environ.get("BASE_SHA") or "")
    ref = ref.strip()
    if not ref:
        raise RuntimeError(
            "review policy base ref is not set: set REVIEW_POLICY_REF or BASE_SHA "
            "(gate-tests.sh exports BASE_SHA); refusing to read the working tree"
        )
    return ref


def load_policy(root: Path | None = None) -> dict:
    """Return ``.github/agent/review-policy.json`` from the base ref.

    ``root`` lets a test build a fixture repository; production callers use the
    repository checkout from ``REPO_ROOT`` (or the file-derived default).
    """
    ref = _base_ref()
    repo = Path(root) if root is not None else ROOT
    result = subprocess.run(
        ["git", "-C", str(repo), "show", f"{ref}:{POLICY_PATH_IN_REPO}"],
        capture_output=True,
        text=True,
        encoding="utf-8",
        check=False,
    )
    if result.returncode != 0:
        raise RuntimeError(
            f"cannot read {POLICY_PATH_IN_REPO} at {ref!r} from {repo}: "
            f"{result.stderr.strip()}"
        )
    try:
        policy = json.loads(result.stdout)
    except json.JSONDecodeError as exc:
        raise RuntimeError(
            f"{POLICY_PATH_IN_REPO} at {ref!r} in {repo} is not valid JSON: {exc}"
        ) from exc
    if not isinstance(policy, dict):
        raise RuntimeError(
            f"{POLICY_PATH_IN_REPO} at {ref!r} in {repo} is not a JSON object"
        )
    return policy
