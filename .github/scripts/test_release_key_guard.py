"""Release signing-key asset guard: content, not non-emptiness.

`release.yml` publishes `release-signing-key.asc` as a release asset. The old
guard was `test -s`, so the literal string ``this is not a key`` passed. This
test pins the content assertions a consumer relies on:

* the armored header is a PUBLIC KEY BLOCK and no ``PRIVATE KEY`` marker appears;
* the key imports/parses and its primary fingerprint equals
  ``RELEASE_GPG_FINGERPRINT`` from the same run;
* exactly one UID is exported, so a multi-UID export cannot ship.

The key-shape cases generate throwaway keys in a temporary ``GNUPGHOME``; no
key material is committed. Where ``gpg`` is absent they skip with a reason,
matching the existing signed-tag test.
"""

from __future__ import annotations

import os
import shutil
import subprocess
import sys
import tempfile
import unittest

ROOT = (
    os.environ.get("REPO_ROOT")
    or os.environ.get("GITHUB_WORKSPACE")
    or os.getcwd()
)
WORKFLOW = os.path.join(ROOT, ".github", "workflows", "release.yml")
GUARD = os.path.join(ROOT, ".github", "scripts", "verify_release_key.py")


def workflow_text() -> str:
    with open(WORKFLOW, encoding="utf-8") as handle:
        return handle.read()


def run(args, env=None):
    return subprocess.run(
        args,
        cwd=ROOT,
        env={**os.environ, **(env or {})},
        capture_output=True,
        text=True,
    )


def guard(asset, fingerprint, env):
    return run([sys.executable, GUARD, asset, fingerprint], env=env)


class WorkflowGuardTests(unittest.TestCase):
    def test_workflow_calls_the_content_guard(self):
        text = workflow_text()
        self.assertIn(
            "verify_release_key.py",
            text,
            "release.yml must call the content guard after exporting the key",
        )
        self.assertNotIn(
            "if [ ! -s release-signing-key.asc ]",
            text,
            "the content-blind non-emptiness guard is still in release.yml",
        )

    def test_guard_script_is_tracked(self):
        self.assertTrue(
            os.path.isfile(GUARD),
            ".github/scripts/verify_release_key.py must exist",
        )


@unittest.skipUnless(shutil.which("gpg"), "gpg not installed; key-shape cases skipped")
class KeyGuardTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.tmp = tempfile.mkdtemp(prefix="release-key-guard-")
        cls.home = os.path.join(cls.tmp, "gnupg")
        os.makedirs(cls.home, mode=0o700)
        # A gpg unpacked outside /usr (the no-root audit setup) still looks for
        # the agent at its build-time path; point it at the one beside it on PATH.
        agent = shutil.which("gpg-agent")
        if agent and not os.path.exists("/usr/bin/gpg-agent"):
            with open(os.path.join(cls.home, "gpg.conf"), "w", encoding="utf-8") as handle:
                handle.write(f"agent-program {agent}\n")
        cls.env = {**os.environ, "GNUPGHOME": cls.home}
        cls.primary = cls._key("Latent Release <release@latent.invalid>")
        cls.second = cls._key("Latent Release Two <release-two@latent.invalid>")
        added = run(
            [
                "gpg", "--batch", "--yes", "--pinentry-mode", "loopback",
                "--passphrase", "", "--quick-add-uid", cls.second,
                "Second Identity <second@latent.invalid>",
            ],
            env=cls.env,
        )
        assert added.returncode == 0, added.stderr
        cls.public = cls._export(cls.primary, secret=False)
        cls.public_two = cls._export(cls.second, secret=False)
        cls.secret = cls._export(cls.primary, secret=True)

    @classmethod
    def _key(cls, uid):
        proc = run(
            [
                "gpg", "--batch", "--yes", "--pinentry-mode", "loopback",
                "--passphrase", "", "--quick-generate-key", uid, "rsa2048",
                "sign", "0",
            ],
            env=cls.env,
        )
        assert proc.returncode == 0, proc.stderr
        listing = run(
            ["gpg", "--batch", "--with-colons", "--fingerprint", uid],
            env=cls.env,
        )
        assert listing.returncode == 0, listing.stderr
        for line in listing.stdout.splitlines():
            if line.startswith("fpr:"):
                return line.split(":")[9]
        raise AssertionError(f"no fingerprint for {uid}")

    @classmethod
    def _export(cls, fingerprint, secret):
        args = ["gpg", "--batch", "--armor"]
        if secret:
            args += ["--pinentry-mode", "loopback", "--passphrase", ""]
        args += ["--export-secret-keys" if secret else "--export", fingerprint]
        proc = run(args, env=cls.env)
        assert proc.returncode == 0, proc.stderr
        path = os.path.join(
            cls.tmp,
            "secret.asc" if secret else f"{fingerprint[-8:]}.asc",
        )
        with open(path, "w", encoding="utf-8") as handle:
            handle.write(proc.stdout)
        return path

    def test_accepts_a_real_single_uid_export(self):
        proc = guard(self.public, self.primary, self.env)
        self.assertEqual(proc.returncode, 0, proc.stdout + proc.stderr)
        self.assertIn("verified", proc.stdout)

    def test_rejects_a_plausible_but_wrong_string(self):
        path = os.path.join(self.tmp, "garbage.asc")
        with open(path, "w", encoding="utf-8") as handle:
            handle.write("this is not a key\n")
        proc = guard(path, self.primary, self.env)
        self.assertNotEqual(proc.returncode, 0)
        self.assertIn("KEY-EXPORT-NOT-A-KEY", proc.stdout)

    def test_rejects_a_private_key_block(self):
        proc = guard(self.secret, self.primary, self.env)
        self.assertNotEqual(proc.returncode, 0)
        self.assertIn("KEY-EXPORT-PRIVATE", proc.stdout)

    def test_rejects_a_two_uid_export(self):
        proc = guard(self.public_two, self.second, self.env)
        self.assertNotEqual(proc.returncode, 0)
        self.assertIn("KEY-EXPORT-MULTI-UID", proc.stdout)

    def test_rejects_a_mismatched_fingerprint(self):
        proc = guard(self.public, "0" * 40, self.env)
        self.assertNotEqual(proc.returncode, 0)
        self.assertIn("KEY-EXPORT-FINGERPRINT", proc.stdout)

    def test_rejects_an_empty_export(self):
        path = os.path.join(self.tmp, "empty.asc")
        open(path, "w", encoding="utf-8").close()
        proc = guard(path, self.primary, self.env)
        self.assertNotEqual(proc.returncode, 0)
        self.assertIn("KEY-EXPORT-EMPTY", proc.stdout)


if __name__ == "__main__":
    unittest.main()
