"""A ref-only pin must be the commit its tag resolves to (#125).

`evaluate_ref_only()` proves a `uses:` change is tag -> 40-hex, but 40 hex alone
is not evidence of immutability: any commit in the same action repository passes.
The publisher now resolves the tag through the API and requires the resolved
commit to be exactly the pinned one; anything it cannot prove fails closed.
"""

from __future__ import annotations

import unittest
from typing import Any, Callable

import ci_ok_publish

OWN = "a" * 40
SIBLING = "b" * 40
TAG_OBJECT = "c" * 40

BASE = (
    "jobs:\n"
    "  build:\n"
    "    steps:\n"
    "      - uses: actions/checkout@v7\n"
)

HEAD_TEMPLATE = BASE.replace("@v7", "@{ref}")


def workflow(ref: str) -> str:
    return HEAD_TEMPLATE.format(ref=ref)


def fetch_from(routes: dict[str, Any]) -> Callable[[str], Any]:
    def fetch(path: str) -> Any:
        if path in routes:
            return routes[path]
        raise RuntimeError(f"GitHub API 404 {path}")

    return fetch


def resolver(routes: dict[str, Any]) -> Callable[[str, str], str]:
    return ci_ok_publish.make_tag_resolver(fetch_from(routes))


def commit_route(tag: str = "v7", sha: str = OWN) -> dict[str, Any]:
    return {
        f"/repos/actions/checkout/git/ref/tags/{tag}": {
            "object": {"type": "commit", "sha": sha}
        }
    }


class RefPinResolutionTests(unittest.TestCase):
    def test_a_pin_to_the_commit_the_tag_points_at_is_accepted(self) -> None:
        ok, detail = ci_ok_publish.evaluate_ref_only(
            BASE, workflow(OWN), resolve_pin=resolver(commit_route())
        )
        self.assertTrue(ok, detail)

    def test_a_pin_to_a_sibling_commit_is_rejected(self) -> None:
        ok, detail = ci_ok_publish.evaluate_ref_only(
            BASE, workflow(SIBLING), resolve_pin=resolver(commit_route())
        )
        self.assertFalse(ok, detail)
        self.assertIn("v7", detail)
        self.assertIn(SIBLING, detail)
        self.assertIn(OWN, detail)

    def test_an_unknown_tag_fails_closed(self) -> None:
        ok, detail = ci_ok_publish.evaluate_ref_only(
            BASE, workflow(OWN), resolve_pin=resolver({})
        )
        self.assertFalse(ok, detail)
        self.assertIn("v7", detail)

    def test_an_annotated_tag_chain_resolves_to_its_commit(self) -> None:
        routes = {
            "/repos/actions/checkout/git/ref/tags/v7": {
                "object": {"type": "tag", "sha": TAG_OBJECT}
            },
            f"/repos/actions/checkout/git/tags/{TAG_OBJECT}": {
                "object": {"type": "commit", "sha": OWN}
            },
        }
        ok, detail = ci_ok_publish.evaluate_ref_only(
            BASE, workflow(OWN), resolve_pin=resolver(routes)
        )
        self.assertTrue(ok, detail)

    def test_the_tag_object_sha_is_not_accepted_as_the_pin(self) -> None:
        # An annotated tag's own object SHA is not a commit; pinning it must fail
        # even though it is 40 hex.
        routes = {
            "/repos/actions/checkout/git/ref/tags/v7": {
                "object": {"type": "tag", "sha": TAG_OBJECT}
            },
            f"/repos/actions/checkout/git/tags/{TAG_OBJECT}": {
                "object": {"type": "commit", "sha": OWN}
            },
        }
        ok, detail = ci_ok_publish.evaluate_ref_only(
            BASE, workflow(TAG_OBJECT), resolve_pin=resolver(routes)
        )
        self.assertFalse(ok, detail)

    def test_a_docker_reference_is_still_rejected(self) -> None:
        base = "jobs:\n  b:\n    steps:\n      - uses: docker://alpine:3.18\n"
        head = "jobs:\n  b:\n    steps:\n      - uses: docker://alpine:3.19\n"
        ok, _ = ci_ok_publish.evaluate_ref_only(
            base, head, resolve_pin=resolver(commit_route())
        )
        self.assertFalse(ok)

    def test_a_resolution_failure_is_not_swallowed(self) -> None:
        def boom(path: str) -> Any:
            raise RuntimeError("GitHub API 403 rate limited")

        ok, detail = ci_ok_publish.evaluate_ref_only(
            BASE,
            workflow(OWN),
            resolve_pin=ci_ok_publish.make_tag_resolver(boom),
        )
        self.assertFalse(ok, detail)
        self.assertIn("rate limited", detail)

    def test_without_a_resolver_the_pure_parse_still_works(self) -> None:
        # Base-branch tests and the offline parser keep their old contract; the
        # publisher is the caller that must pass a resolver.
        ok, detail = ci_ok_publish.evaluate_ref_only(BASE, workflow(OWN))
        self.assertTrue(ok, detail)


class EvaluateRunWiringTests(unittest.TestCase):
    def facts(self) -> dict[str, Any]:
        return {
            "repo": "HugoXK/latent",
            "head_sha": OWN,
            "default_branch": "main",
            "run_path": ".github/workflows/ci.yml",
            "run_workflow_id": 1,
            "trusted_workflow_id": 1,
            "run_event": "pull_request",
            "run_head_sha": OWN,
            "run_head_repo": "HugoXK/latent",
            "ci_blob_head": "head-blob",
            "ci_blob_base": "base-blob",
            "ci_text_head": workflow(SIBLING),
            "ci_text_base": BASE,
            "pr_open": True,
            "pr_base": "main",
            "pr_head_sha": OWN,
        }

    def test_evaluate_run_rejects_a_sibling_pin(self) -> None:
        ok, detail = ci_ok_publish.evaluate_run(
            self.facts(), resolve_pin=resolver(commit_route())
        )
        self.assertFalse(ok, detail)

    def test_evaluate_run_accepts_the_tag_commit(self) -> None:
        facts = self.facts()
        facts["ci_text_head"] = workflow(OWN)
        ok, detail = ci_ok_publish.evaluate_run(
            facts, resolve_pin=resolver(commit_route())
        )
        self.assertTrue(ok, detail)


if __name__ == "__main__":
    unittest.main()
