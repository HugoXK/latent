"""A release dispatch must be able to name the commit it ships.

`verify` otherwise reads the newest green `main` when it starts, so a merge
between dispatch and tag changes the release. The guard is textual because the
workflow runs before checkout and has no code under test to import.
"""
from pathlib import Path

WORKFLOW = Path(__file__).resolve().parents[1] / ".github/workflows/release.yml"


def test_dispatch_takes_a_sha_and_checks_that_commit() -> None:
    text = WORKFLOW.read_text(encoding="utf-8")
    assert "      sha:" in text
    assert "REQUESTED_SHA: ${{ inputs.sha }}" in text
    assert '--commit "$SHA"' in text


def test_requested_sha_must_be_an_ancestor_of_main() -> None:
    text = WORKFLOW.read_text(encoding="utf-8")
    assert "git merge-base --is-ancestor" in text
    assert "origin/main" in text
