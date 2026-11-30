"""Release inputs: the version is validated before a tag exists, and the
signed-tag job can only run from a manual dispatch.

Two gaps recorded in `#214`'s security clearance (`#216`):

* `sign-tag` built `v$VERSION` from a dispatch input before anything validated
  it, so a typo (`0.3`, `v0.3.0`, empty) created and pushed a tag that `publish`
  then refused — a tag no release points at, which is worse than a refused run.
* `release.yml` is `workflow_dispatch` only. That is the property keeping the
  write scopes away from PR-triggered runs, and nothing asserted it.

The guard needs no gpg: it validates an input. The order property is driven with
the real signing script against a throwaway repository and a bare remote, where
the version must be refused before any tag object exists and before any ref moves
— a non-zero exit alone would not prove that.
"""

from __future__ import annotations

import os
import re
import unittest

import test_signed_tag as harness

ROOT = harness.ROOT
WORKFLOW = harness.WORKFLOW

# The workflow lines that would hand `sign-tag`'s write scope to a non-manual run.
FORBIDDEN_TRIGGERS = ("pull_request", "pull_request_target", "push")

ON_LINE = re.compile(r"^on:\s*(#.*)?$", re.M)

GUARD_STEP = "Validate the release version"

# The four shapes the card names: nothing, a missing part, a prefixed tag, and a
# suffix on a short version. `0.3.0-rc` is deliberately absent: a hyphenated
# version is a prerelease (`#127`) and `release.py` accepts it, so refusing it
# here would make the tag disagree with the documented publish rule.
MALFORMED_VERSIONS = ("", "0.3", "v0.3.0", "0.3-rc", "0.3.0 ")

VALID_VERSIONS = ("0.3.0", "0.3.0-rc.1", "1.0.0")


def workflow_text() -> str:
    with open(WORKFLOW, encoding="utf-8") as handle:
        return handle.read()


def triggers(text: str) -> list[str]:
    """The event names under the top-level `on:` key, comments excluded."""
    match = ON_LINE.search(text)
    assert match is not None, "release.yml has no top-level `on:` block"
    found: list[str] = []
    for line in text[match.end():].splitlines():
        stripped = line.strip()
        if not stripped or stripped.startswith("#"):
            continue
        indent = len(line) - len(line.lstrip())
        if indent == 0:
            break
        if indent == 2 and stripped.endswith(":") and not stripped.startswith("-"):
            found.append(stripped[:-1])
    return found


def assert_dispatch_only(text: str) -> None:
    found = triggers(text)
    forbidden = [name for name in found if name in FORBIDDEN_TRIGGERS]
    assert not forbidden, (
        f"release.yml also runs on {forbidden}; a non-dispatch trigger reaches the "
        "signing job's write scope without a human asking for a release"
    )
    assert found == ["workflow_dispatch"], (
        f"release.yml must be workflow_dispatch only, found {found}"
    )


def step_run(job: str, name: str) -> str | None:
    """The `run:` body of the step called `name` in `job`, dedented, or None."""
    block = harness.job_block(job)
    start = re.search(rf"(?m)^      - name: {re.escape(name)}\s*$", block)
    if start is None:
        return None
    rest = block[start.end():]
    stop = re.search(r"(?m)^      - |^  [a-z]", rest)
    chunk = rest[: stop.start()] if stop else rest
    lines = chunk.splitlines()
    for index, line in enumerate(lines):
        if line.strip() != "run: |":
            continue
        indent = len(line) - len(line.lstrip()) + 2
        body: list[str] = []
        for follow in lines[index + 1:]:
            if not follow.strip():
                body.append("")
                continue
            if len(follow) - len(follow.lstrip()) < indent:
                break
            body.append(follow[indent:])
        return "\n".join(body)
    return None


class TriggerSurfaceTests(unittest.TestCase):
    """`release.yml` is manual-only, and a comment is not a trigger."""

    def test_release_yml_is_workflow_dispatch_only(self) -> None:
        assert_dispatch_only(workflow_text())

    def test_adding_any_other_trigger_fails_the_assertion(self) -> None:
        base = workflow_text()
        for name in FORBIDDEN_TRIGGERS + ("schedule", "release"):
            with self.subTest(trigger=name):
                mutated = base.replace(
                    "on:\n  workflow_dispatch:", f"on:\n  {name}:\n  workflow_dispatch:", 1
                )
                self.assertNotEqual(mutated, base, "the trigger block moved")
                with self.assertRaises(AssertionError):
                    assert_dispatch_only(mutated)

    def test_naming_a_trigger_outside_the_on_block_is_not_a_trigger(self) -> None:
        # A substring assertion would fail on this text while the workflow is
        # safe; the trigger surface is the `on:` mapping, nothing else.
        base = workflow_text()
        mutated = base.replace(
            "on:\n  workflow_dispatch:",
            "on:\n  # pull_request and push are deliberately absent\n  workflow_dispatch:",
            1,
        )
        self.assertNotEqual(mutated, base)
        assert_dispatch_only(mutated)


class VersionGuardTests(unittest.TestCase):
    """The guard refuses a malformed version, and it is only a validator.

    `verify` is the only job every mode waits on and `sign-tag` requires it to
    succeed, so a refusal there is what keeps a stray tag out of the repository.
    """

    @classmethod
    def setUpClass(cls) -> None:
        # A tree without the guard still gets driven: the stand-in `true` lets
        # the malformed case below fail on the version being accepted, which is
        # the defect — not on a probe for a step name.
        cls.guard = step_run("verify", GUARD_STEP) or "true"

    def run_guard(self, version: str):
        return harness.run(
            ["bash", "-c", self.guard], cwd=ROOT, env={**os.environ, "VERSION": version}
        )

    def test_a_malformed_version_is_refused_by_name(self) -> None:
        for version in MALFORMED_VERSIONS:
            with self.subTest(version=version):
                result = self.run_guard(version)
                self.assertNotEqual(result.returncode, 0, f"{version!r} was accepted")
                output = result.stdout + result.stderr
                self.assertIn("VERSION-INVALID", output, output)

    def test_a_valid_version_passes_the_guard(self) -> None:
        for version in VALID_VERSIONS:
            with self.subTest(version=version):
                result = self.run_guard(version)
                self.assertEqual(result.returncode, 0, f"{version!r}: {result.stderr}")

    def test_the_guard_creates_no_tag_itself(self) -> None:
        self.assertNotIn("git tag", self.guard)

    def test_the_signing_job_cannot_start_without_a_successful_verify(self) -> None:
        sign = harness.job_block("sign-tag")
        self.assertIn("needs: verify", sign)
        self.assertIn("needs.verify.result == 'success'", sign)
        self.assertNotIn("git tag", harness.job_block("verify"))


class VersionBeforeTagTests(unittest.TestCase):
    """Drive verify's guard, then the real signing script, like the job graph.

    The order is the property: a refusal must leave the bare remote exactly as it
    was. This half needs `gpg`; where it is absent it skips and says why.
    """

    @classmethod
    def setUpClass(cls) -> None:
        cls.guard = step_run("verify", GUARD_STEP) or "true"
        harness.SignTagScriptTests.setUpClass()
        fixture = harness.SignTagScriptTests
        # The guard calls release.py by its workspace-relative path.
        target = os.path.join(fixture.repo, ".github", "scripts")
        os.makedirs(target, exist_ok=True)
        with open(os.path.join(ROOT, ".github", "scripts", "release.py"), encoding="utf-8") as src:
            script = src.read()
        with open(os.path.join(target, "release.py"), "w", encoding="utf-8") as dest:
            dest.write(script)

    @classmethod
    def tearDownClass(cls) -> None:
        harness.SignTagScriptTests.tearDownClass()

    @property
    def fixture(self):
        return harness.SignTagScriptTests

    def setUp(self) -> None:
        self.purge_tags()

    def tearDown(self) -> None:
        self.purge_tags()

    def purge_tags(self) -> None:
        for tag in self.local_tags():
            harness.run(["git", "tag", "-d", tag], cwd=self.fixture.repo)
            harness.run(["git", "push", "origin", "--delete", tag], cwd=self.fixture.repo)

    def local_tags(self) -> list[str]:
        listing = harness.run(["git", "tag", "-l"], cwd=self.fixture.repo)
        return [line for line in listing.stdout.splitlines() if line.strip()]

    def remote_tags(self) -> str:
        listing = harness.run(["git", "ls-remote", "--tags", "origin"], cwd=self.fixture.repo)
        return listing.stdout.strip()

    def run_guard(self, version: str):
        return harness.run(
            ["bash", "-c", self.guard],
            cwd=self.fixture.repo,
            env={**os.environ, "VERSION": version},
        )

    def run_signing(self, version: str):
        env = {
            **os.environ,
            "GNUPGHOME": self.fixture.home,
            "VERSION": version,
            "RELEASE_SHA": self.fixture.first,
            "RELEASE_GPG_PRIVATE_KEY": self.fixture.private_key,
            "RELEASE_GPG_FINGERPRINT": self.fixture.fingerprint,
        }
        return harness.run(
            ["bash", "-c", harness.sign_tag_script()], cwd=self.fixture.repo, env=env
        )

    def attempt_release(self, version: str) -> str:
        """Verify's guard, then signing only if the guard passed."""
        guard = self.run_guard(version)
        if guard.returncode != 0:
            return f"refused: {guard.stdout.strip()}"
        signing = self.run_signing(version)
        if signing.returncode != 0:
            return f"signing failed: {signing.stdout.strip()}"
        return "signed"

    def test_a_malformed_version_never_reaches_the_signing_step(self) -> None:
        for version in MALFORMED_VERSIONS:
            with self.subTest(version=version):
                before = self.remote_tags()
                outcome = self.attempt_release(version)
                self.assertTrue(
                    outcome.startswith("refused: "),
                    f"{version!r} reached the signing step ({outcome})",
                )
                self.assertIn("VERSION-INVALID", outcome)
                self.assertEqual(self.remote_tags(), before, f"{version!r} moved a remote ref")
                self.assertEqual(self.local_tags(), [], f"{version!r} created a local tag")

    def test_a_valid_version_signs_the_verified_commit(self) -> None:
        for version in VALID_VERSIONS:
            with self.subTest(version=version):
                outcome = self.attempt_release(version)
                self.assertEqual(outcome, "signed", f"{version!r} was refused: {outcome}")
                self.assertIn(f"v{version}", self.remote_tags(), f"{version!r} pushed no tag")
                tagged = harness.run(
                    ["git", "rev-list", "-n1", f"v{version}"], cwd=self.fixture.repo
                ).stdout.strip()
                self.assertEqual(
                    tagged,
                    self.fixture.first,
                    "the tag must point at the verified sha the workflow declares, "
                    "not at the dispatched ref",
                )
                self.purge_tags()


if __name__ == "__main__":
    unittest.main()
