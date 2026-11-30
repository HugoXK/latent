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


def release_create_command(publish_block: str) -> str:
    """The `gh release create ...` invocation with comments stripped.

    A comment mentioning a flag is not the flag. Strip whole-line comments, join
    the backslash continuations, then return the command text so an assertion can
    be scoped to what actually runs.
    """
    lines = [
        line for line in publish_block.splitlines() if not line.lstrip().startswith("#")
    ]
    body = "\n".join(lines)
    match = re.search(
        r"^\s*gh release create(?:.*?\\\n)*.*$", body, re.MULTILINE
    )
    assert match, "gh release create not found in the publish job"
    return match.group(0).replace("\\\n", " ")



def make_key(home: str) -> str:
    """Create a throwaway key in `home` and return its fingerprint."""
    os.makedirs(home, mode=0o700, exist_ok=True)
    env = {"GNUPGHOME": home}
    params = os.path.join(home, "key.params")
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
    generated = run(["gpg", "--batch", "--gen-key", params], cwd=home, env=env)
    assert generated.returncode == 0, generated.stderr
    listing = run(["gpg", "--batch", "--with-colons", "--list-secret-keys"], cwd=home, env=env)
    return next(
        line.split(":")[9] for line in listing.stdout.splitlines() if line.startswith("fpr:")
    )


def sign_tag_script() -> str:
    """The real `run:` block of the sign-tag step, dedented, so it can be executed."""
    lines = job_block("sign-tag").splitlines()
    try:
        start = next(i for i, line in enumerate(lines) if line.strip() == "run: |")
    except StopIteration:  # pragma: no cover - the step always has one
        raise AssertionError("sign-tag has no run block")
    indent = len(lines[start]) - len(lines[start].lstrip()) + 2
    body: list[str] = []
    for line in lines[start + 1 :]:
        if not line.strip():
            body.append("")
            continue
        if len(line) - len(line.lstrip()) < indent:
            break
        body.append(line[indent:])
    return "\n".join(body).strip("\n") + "\n"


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
        self.assertIn('git push origin "refs/tags/$TAG"', sign)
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
        # The flag must be in the command, not in a comment: asserting on the
        # whole job block passed while a comment mentioning --verify-tag stayed
        # behind after the real argument was deleted.
        command = release_create_command(job_block("publish"))
        self.assertIn("--verify-tag", command.split())
        self.assertNotIn("--target", command.split(), "publish still mints its own tag")

    def test_a_retry_reuses_a_verified_tag_or_refuses_by_name(self) -> None:
        sign = job_block("sign-tag")
        self.assertIn('git ls-remote --exit-code --tags origin "refs/tags/$TAG"', sign)
        self.assertIn('git fetch --quiet origin "refs/tags/$TAG:refs/tags/$TAG"', sign)
        self.assertIn("TAG-EXISTS-UNVERIFIED", sign)
        self.assertIn("TAG-EXISTS-MISMATCH", sign)
        self.assertIn('git rev-list -n1 "$TAG"', sign)
        self.assertIn("reusing it", sign)

    def test_the_signing_job_does_not_carry_an_unused_token(self) -> None:
        sign = job_block("sign-tag")
        self.assertNotIn("GH_TOKEN", sign)

    def test_attest_still_publishes_after_provenance(self) -> None:
        attest = job_block("attest")
        self.assertIn("needs: [verify, publish]", attest)
        self.assertIn('gh release edit "v$VERSION" --draft=false', attest)



class KeyDistributionTests(unittest.TestCase):
    """A consumer must be able to obtain the public key the tag was signed with."""

    def test_the_public_key_is_exported_and_shipped_with_the_release(self) -> None:
        sign = job_block("sign-tag")
        publish = job_block("publish")
        self.assertIn(
            'gpg --armor --export "$RELEASE_GPG_FINGERPRINT" > release-signing-key.asc',
            sign,
        )
        self.assertIn("release-signing-key.asc", sign)
        self.assertIn("release-signing-key.fingerprint", sign)
        self.assertIn("name: release-signing-key", sign)
        self.assertIn("name: release-signing-key", publish)
        self.assertIn("release-signing-key.asc", publish)
        self.assertIn("release-signing-key.fingerprint", publish)

    def test_an_empty_key_export_is_refused_by_name(self) -> None:
        sign = job_block("sign-tag")
        self.assertIn("verify_release_key.py", sign)
        with open(
            os.path.join(ROOT, ".github", "scripts", "verify_release_key.py"),
            encoding="utf-8",
        ) as handle:
            guard = handle.read()
        self.assertIn("KEY-EXPORT-EMPTY", guard)
        with open(os.path.join(ROOT, "docs", "release.md"), encoding="utf-8") as handle:
            doc = handle.read()
        self.assertIn("KEY-EXPORT-EMPTY", doc)

    def test_an_existing_release_is_refused_by_name(self) -> None:
        publish = job_block("publish")
        self.assertIn("RELEASE-EXISTS-DRAFT", publish)
        self.assertIn("RELEASE-EXISTS-PUBLISHED", publish)
        with open(os.path.join(ROOT, "docs", "release.md"), encoding="utf-8") as handle:
            doc = handle.read()
        self.assertIn("RELEASE-EXISTS-DRAFT", doc)
        self.assertIn("RELEASE-EXISTS-PUBLISHED", doc)

    def test_the_docs_name_the_artifact_and_the_commands(self) -> None:
        with open(os.path.join(ROOT, "docs", "release.md"), encoding="utf-8") as handle:
            doc = handle.read()
        self.assertIn("release-signing-key.asc", doc)
        self.assertIn("release-signing-key.fingerprint", doc)
        self.assertIn("gh release download v0.3.0", doc)
        self.assertIn("gpg --import release-signing-key.asc", doc)
        self.assertIn("gpg --fingerprint", doc)
        self.assertIn("git tag -v v0.3.0", doc)

    def test_the_private_key_never_reaches_the_repository(self) -> None:
        workflow = workflow_text()
        self.assertNotIn("RELEASE_GPG_PRIVATE_KEY }} >", workflow)
        self.assertIn('printf \'%s\\n\' "$RELEASE_GPG_PRIVATE_KEY" > "$KEY_FILE"', workflow)

class SignTagScriptTests(unittest.TestCase):
    """Drive the workflow's own `run:` block against a temp repo and a bare remote.

    String presence cannot prove the retry invariant: `if false; then` keeps every
    message and passes a textual assertion while reusing a tag on another commit.
    Executing the block is the only way to falsify that mutation.
    """

    @classmethod
    def setUpClass(cls) -> None:
        if not have_gpg():
            raise unittest.SkipTest("gpg is not installed; the step needs it")
        cls.tmp = tempfile.mkdtemp(prefix="latent-sign-step-")
        cls.home = os.path.join(cls.tmp, "gnupg")
        cls.fingerprint = make_key(cls.home)
        exported = run(
            ["gpg", "--batch", "--armor", "--export-secret-keys", cls.fingerprint],
            cwd=cls.tmp,
            env={"GNUPGHOME": cls.home},
        )
        assert exported.returncode == 0, exported.stderr
        cls.private_key = exported.stdout
        cls.remote = os.path.join(cls.tmp, "remote.git")
        assert run(["git", "init", "--bare", "-q", cls.remote], cwd=cls.tmp).returncode == 0
        cls.repo = os.path.join(cls.tmp, "work")
        os.makedirs(cls.repo)
        scripts = os.path.join(cls.repo, ".github", "scripts")
        os.makedirs(scripts)
        shutil.copy2(
            os.path.join(ROOT, ".github", "scripts", "verify_release_key.py"),
            scripts,
        )
        for args in (
            ["git", "init", "-q"],
            ["git", "config", "user.name", "Latent Release Test"],
            ["git", "config", "user.email", "release-test@latent.invalid"],
            ["git", "remote", "add", "origin", cls.remote],
        ):
            assert run(args, cwd=cls.repo).returncode == 0, f"failed: {args}"
        for name in ("first", "second"):
            with open(os.path.join(cls.repo, "notes.txt"), "a", encoding="utf-8") as handle:
                handle.write(f"{name}\n")
            assert run(["git", "add", "-A"], cwd=cls.repo).returncode == 0
            assert run(["git", "commit", "-q", "-m", name], cwd=cls.repo).returncode == 0
            sha = run(["git", "rev-parse", "HEAD"], cwd=cls.repo).stdout.strip()
            if name == "first":
                cls.first = sha
            else:
                cls.second = sha

    @classmethod
    def tearDownClass(cls) -> None:
        if getattr(cls, "tmp", None):
            shutil.rmtree(cls.tmp, ignore_errors=True)

    def setUp(self) -> None:
        run(["git", "tag", "-d", "v9"], cwd=self.repo)
        run(["git", "push", "origin", "--delete", "v9"], cwd=self.repo)

    def remote_tag(self) -> str:
        listing = run(["git", "ls-remote", "--tags", "origin", "refs/tags/v9"], cwd=self.repo)
        return listing.stdout.strip()

    def publish_tag(self, sha: str, signed: bool) -> None:
        args = ["git", "tag", "-s", "-u", self.fingerprint, "-m", "v9", "v9", sha]
        if not signed:
            args = ["git", "tag", "-a", "-m", "v9", "v9", sha]
        built = run(args, cwd=self.repo, env={"GNUPGHOME": self.home})
        self.assertEqual(built.returncode, 0, built.stderr)
        pushed = run(["git", "push", "origin", "refs/tags/v9"], cwd=self.repo)
        self.assertEqual(pushed.returncode, 0, pushed.stderr)

    def run_step(self, release_sha: str, fingerprint: str | None = None) -> subprocess.CompletedProcess:
        env = {
            **os.environ,
            "GNUPGHOME": self.home,
            "VERSION": "9",
            "RELEASE_SHA": release_sha,
            "RELEASE_GPG_PRIVATE_KEY": self.private_key,
            "RELEASE_GPG_FINGERPRINT": fingerprint or self.fingerprint,
        }
        return run(["bash", "-c", sign_tag_script()], cwd=self.repo, env=env)

    def test_a_fresh_run_signs_and_pushes_the_tag(self) -> None:
        result = self.run_step(self.first)
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertNotEqual(self.remote_tag(), "", "no tag was pushed")
        fingerprint_file = os.path.join(self.repo, "release-signing-key.fingerprint")
        self.assertTrue(os.path.exists(fingerprint_file), "no fingerprint asset was written")
        with open(fingerprint_file, encoding="utf-8") as handle:
            self.assertEqual(handle.read().strip(), self.fingerprint)

    def test_a_retry_over_the_same_verified_commit_reuses_the_tag(self) -> None:
        self.assertEqual(self.run_step(self.first).returncode, 0)
        before = self.remote_tag()
        retry = self.run_step(self.first)
        self.assertEqual(retry.returncode, 0, retry.stderr)
        self.assertIn("reusing it", retry.stdout)
        self.assertEqual(self.remote_tag(), before, "the retry moved the published tag")

    def test_a_tag_on_another_commit_is_refused_by_name(self) -> None:
        self.publish_tag(self.second, signed=True)
        before = self.remote_tag()
        result = self.run_step(self.first)
        self.assertNotEqual(result.returncode, 0, "a tag on another commit was reused")
        self.assertIn("TAG-EXISTS-MISMATCH", result.stdout + result.stderr)
        self.assertEqual(self.remote_tag(), before, "the refused run pushed a tag")

    def test_an_unsigned_tag_is_refused_by_name(self) -> None:
        self.publish_tag(self.first, signed=False)
        before = self.remote_tag()
        result = self.run_step(self.first)
        self.assertNotEqual(result.returncode, 0, "an unsigned tag was reused")
        self.assertIn("TAG-EXISTS-UNVERIFIED", result.stdout + result.stderr)
        self.assertEqual(self.remote_tag(), before, "the refused run pushed a tag")

    def test_a_wrong_fingerprint_pushes_nothing(self) -> None:
        result = self.run_step(self.first, fingerprint="0" * 40)
        self.assertNotEqual(result.returncode, 0, "signing succeeded with the wrong fingerprint")
        self.assertEqual(self.remote_tag(), "", "a failed signing run pushed a tag")

    def test_the_step_signs_verifies_then_pushes(self) -> None:
        # Look only at the creation path: the retry branch legitimately runs
        # `git tag -v` before any signing, so a global index comparison would
        # assert the wrong thing (it failed exactly that way in a gpg container).
        script = sign_tag_script()
        create_path = script.split('git tag -d "$TAG"', 1)[1]
        steps = ("git tag -s", "git tag -v", "git push origin")
        missing = [token for token in steps if token not in create_path]
        self.assertEqual(missing, [], f"the creation path lost steps: {missing}")
        positions = [create_path.index(token) for token in steps]
        self.assertEqual(
            positions,
            sorted(positions),
            "the step must sign, verify, then push",
        )


if __name__ == "__main__":
    unittest.main()
