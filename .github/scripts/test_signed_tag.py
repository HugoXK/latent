"""Signed release tags: verifiable when real, detectable when tampered.

The release workflow creates `v<version>` on the verified commit from the secret
store, pushes it, and only then creates the GitHub release against that tag, so a
published release cannot be re-pointed silently. This test pins the two properties
the workflow depends on, and the workflow structure that provides them:

* a tag signed with a throwaway key verifies (`git tag -v` prints a good signature)
  and resolves to the commit that was signed;
* a re-created unsigned tag and a tampered tag object do not verify.

The git-level cases need `gpg` (present on the GitHub runner). Where it is absent
they skip with a printed reason; the workflow assertions always run.
"""

from __future__ import annotations

import os
import re
import shutil
import subprocess
import tempfile
import unittest

ROOT = (
    os.environ.get("REPO_ROOT")
    or os.environ.get("GITHUB_WORKSPACE")
    or os.getcwd()
)
WORKFLOW = os.path.join(ROOT, ".github", "workflows", "release.yml")


def workflow_text() -> str:
    with open(WORKFLOW, encoding="utf-8") as handle:
        return handle.read()


def job_block(name: str) -> str:
    match = re.search(rf"^  {name}:\n(?:.*\n)*?(?=^  [a-z-]+:\n|\Z)", workflow_text(), re.M)
    assert match, f"job {name} not found"
    return match.group(0)


def run(args: list[str], cwd: str, env: dict[str, str] | None = None) -> subprocess.CompletedProcess:
    return subprocess.run(
        args,
        cwd=cwd,
        env={**os.environ, **(env or {})},
        capture_output=True,
        text=True,
        check=False,
    )


def have_gpg() -> bool:
    return shutil.which("gpg") is not None


class SignedTagTests(unittest.TestCase):
    """A throwaway key in a throwaway repository — no network, no real identity."""

    @classmethod
    def setUpClass(cls) -> None:
        if not have_gpg():
            raise unittest.SkipTest("gpg is not installed; the git-level cases need it")
        cls.tmp = tempfile.mkdtemp(prefix="latent-signed-tag-")
        cls.repo = os.path.join(cls.tmp, "repo")
        cls.home = os.path.join(cls.tmp, "gnupg")
        os.makedirs(cls.repo)
        os.makedirs(cls.home, mode=0o700)
        cls.env = {"GNUPGHOME": cls.home}

        params = os.path.join(cls.tmp, "key.params")
        with open(params, "w", encoding="utf-8") as handle:
            handle.write(
                "%no-protection\n"
                "Key-Type: RSA\n"
                "Key-Length: 3072\n"
                "Name-Real: Latent Release Test\n"
                "Name-Email: release-test@latent.invalid\n"
                "Expire-Date: 0\n"
                "%commit\n"
            )
        generated = run(["gpg", "--batch", "--gen-key", params], cwd=cls.tmp, env=cls.env)
        assert generated.returncode == 0, generated.stderr

        listing = run(
            ["gpg", "--batch", "--with-colons", "--list-secret-keys"],
            cwd=cls.tmp,
            env=cls.env,
        )
        fingerprint = next(
            line.split(":")[9] for line in listing.stdout.splitlines() if line.startswith("fpr:")
        )
        cls.fingerprint = fingerprint

        for args in (
            ["git", "init", "-q"],
            ["git", "config", "user.name", "Latent Release Test"],
            ["git", "config", "user.email", "release-test@latent.invalid"],
            ["git", "config", "user.signingkey", fingerprint],
        ):
            assert run(args, cwd=cls.repo).returncode == 0, f"failed: {args}"
        with open(os.path.join(cls.repo, "notes.txt"), "w", encoding="utf-8") as handle:
            handle.write("release content\n")
        assert run(["git", "add", "-A"], cwd=cls.repo).returncode == 0
        committed = run(["git", "commit", "-q", "-m", "release commit"], cwd=cls.repo)
        assert committed.returncode == 0, committed.stderr

    @classmethod
    def tearDownClass(cls) -> None:
        if getattr(cls, "tmp", None):
            shutil.rmtree(cls.tmp, ignore_errors=True)

    def setUp(self) -> None:
        run(["git", "tag", "-d", "v9"], cwd=self.repo)
        signed = run(
            ["git", "tag", "-s", "-u", self.fingerprint, "-m", "latent v9", "v9", "HEAD"],
            cwd=self.repo,
            env=self.env,
        )
        self.assertEqual(signed.returncode, 0, signed.stderr)

    def test_a_signed_tag_verifies_and_points_at_the_signed_commit(self) -> None:
        verified = run(["git", "tag", "-v", "v9"], cwd=self.repo, env=self.env)
        self.assertEqual(verified.returncode, 0, verified.stderr)
        output = verified.stdout + verified.stderr
        self.assertIn("Good signature", output)
        self.assertIn("Latent Release Test", output)

        head = run(["git", "rev-parse", "HEAD"], cwd=self.repo).stdout.strip()
        tagged = run(["git", "rev-list", "-n1", "v9"], cwd=self.repo).stdout.strip()
        self.assertEqual(tagged, head)

    def test_a_recreated_unsigned_tag_does_not_verify(self) -> None:
        run(["git", "tag", "-d", "v9"], cwd=self.repo)
        recreated = run(["git", "tag", "-a", "-m", "re-pointed", "v9", "HEAD"], cwd=self.repo)
        self.assertEqual(recreated.returncode, 0, recreated.stderr)
        verified = run(["git", "tag", "-v", "v9"], cwd=self.repo, env=self.env)
        self.assertNotEqual(verified.returncode, 0, "an unsigned tag verified")

    def test_a_tampered_tag_object_does_not_verify(self) -> None:
        tag_object = run(["git", "rev-parse", "v9"], cwd=self.repo).stdout.strip()
        body = run(["git", "cat-file", "-p", tag_object], cwd=self.repo).stdout
        self.assertIn("latent v9", body)
        tampered = body.replace("latent v9", "latent v9 tampered", 1)
        rewritten = subprocess.run(
            ["git", "hash-object", "-t", "tag", "-w", "--stdin"],
            cwd=self.repo,
            input=tampered,
            capture_output=True,
            text=True,
            check=False,
        )
        self.assertEqual(rewritten.returncode, 0, rewritten.stderr)
        moved = run(["git", "update-ref", "refs/tags/v9", rewritten.stdout.strip()], cwd=self.repo)
        self.assertEqual(moved.returncode, 0, moved.stderr)
        verified = run(["git", "tag", "-v", "v9"], cwd=self.repo, env=self.env)
        self.assertNotEqual(verified.returncode, 0, "a tampered tag verified")


class WorkflowTests(unittest.TestCase):
    """The workflow must sign first, then attach the release to that tag."""

    def test_the_tag_is_signed_before_the_release_is_created(self) -> None:
        sign = job_block("sign-tag")
        publish = job_block("publish")
        self.assertIn("needs: verify", sign)
        self.assertIn("inputs.mode == 'publish'", sign)
        self.assertIn("needs: [verify, sign-tag]", publish)
        self.assertIn("needs.sign-tag.result == 'success'", publish)

    def test_the_signing_material_comes_from_the_secret_store(self) -> None:
        sign = job_block("sign-tag")
        self.assertIn("secrets.RELEASE_GPG_PRIVATE_KEY", sign)
        self.assertIn("secrets.RELEASE_GPG_FINGERPRINT", sign)
        self.assertIn('git tag -s -u "$RELEASE_GPG_FINGERPRINT"', sign)
        self.assertIn('git push origin "refs/tags/v$VERSION"', sign)
        self.assertIn('gpg --batch --import "$KEY_FILE"', sign)
        self.assertIn('trap \'rm -f "$KEY_FILE"\' EXIT', sign)
        self.assertIn("umask 077", sign)
        self.assertNotIn("${{ secrets.RELEASE_GPG_PRIVATE_KEY }}", sign.split("env:", 1)[1].split("run:", 1)[1])

    def test_missing_key_material_refuses_the_release(self) -> None:
        sign = job_block("sign-tag")
        self.assertIn(
            "RELEASE_GPG_PRIVATE_KEY and RELEASE_GPG_FINGERPRINT are required", sign
        )
        self.assertIn("exit 1", sign)

    def test_publish_attaches_to_the_existing_signed_tag(self) -> None:
        publish = job_block("publish")
        self.assertIn("--verify-tag", publish)
        self.assertNotIn("--target", publish, "publish still mints its own tag")

    def test_attest_still_publishes_after_provenance(self) -> None:
        attest = job_block("attest")
        self.assertIn("needs: [verify, publish]", attest)
        self.assertIn('gh release edit "v$VERSION" --draft=false', attest)


if __name__ == "__main__":
    unittest.main()
