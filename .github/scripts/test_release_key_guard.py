"""Release signing-key asset guard: content, not non-emptiness.

`release.yml` publishes `release-signing-key.asc` as a release asset. The old
guard was `test -s`, so the literal string ``this is not a key`` passed. This
test extracts the guard block the workflow actually ships and drives it:

* the armored header is a PUBLIC KEY BLOCK and no ``PRIVATE KEY`` marker appears;
* the key parses and its primary fingerprint equals ``RELEASE_GPG_FINGERPRINT``;
* exactly one UID is exported, so a multi-UID export cannot ship;
* empty and missing exports still fail closed, with named reasons.

The key-shape cases generate throwaway keys in a temporary ``GNUPGHOME``; no
key material is committed. Where ``gpg`` is absent they skip with a reason,
matching the existing signed-tag test.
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
BEGIN = "# --- key-export guard BEGIN ---"
END = "# --- key-export guard END ---"
ASSET = "release-signing-key.asc"


def workflow_text() -> str:
    with open(WORKFLOW, encoding="utf-8") as handle:
        return handle.read()


def guard_source() -> str:
    text = workflow_text()
    match = re.search(re.escape(BEGIN) + r"\n(.*?)" + re.escape(END), text, re.S)
    assert match, "the key-export guard markers are missing from release.yml"
    lines = []
    for line in match.group(1).splitlines():
        lines.append(line[10:] if line.startswith(" " * 10) else line.lstrip())
    return "set -euo pipefail\n" + "\n".join(lines) + "\n"


def run_guard(
    workdir: str,
    fingerprint: str,
    asset_text: str | None,
    extra_env: dict[str, str] | None = None,
) -> subprocess.CompletedProcess:
    if asset_text is not None:
        with open(os.path.join(workdir, ASSET), "w", encoding="utf-8") as handle:
            handle.write(asset_text)
    with open(os.path.join(workdir, "guard.sh"), "w", encoding="utf-8") as handle:
        handle.write(guard_source())
    return subprocess.run(
        ["bash", "guard.sh"],
        cwd=workdir,
        env={**os.environ, "RELEASE_GPG_FINGERPRINT": fingerprint, **(extra_env or {})},
        capture_output=True,
        text=True,
    )


def gpg_run(args, env):
    return subprocess.run(
        args,
        env={**os.environ, **env},
        capture_output=True,
        text=True,
    )


class WorkflowGuardTests(unittest.TestCase):
    def test_the_workflow_ships_the_content_guard(self):
        text = workflow_text()
        self.assertIn(BEGIN, text)
        self.assertIn(END, text)
        self.assertNotIn(
            "if [ ! -s release-signing-key.asc ]",
            text,
            "the content-blind non-emptiness guard is still in release.yml",
        )
        for code in (
            "KEY-EXPORT-EMPTY",
            "KEY-EXPORT-NOT-A-KEY",
            "KEY-EXPORT-PRIVATE",
            "KEY-EXPORT-FINGERPRINT",
            "KEY-EXPORT-MULTI-UID",
        ):
            self.assertIn(code, text)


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
        added = gpg_run(
            [
                "gpg", "--batch", "--yes", "--pinentry-mode", "loopback",
                "--passphrase", "", "--quick-add-uid", cls.second,
                "Second Identity <second@latent.invalid>",
            ],
            cls.env,
        )
        assert added.returncode == 0, added.stderr
        cls.public = cls._export(cls.primary, secret=False)
        cls.public_two = cls._export(cls.second, secret=False)
        cls.secret = cls._export(cls.primary, secret=True)

    @classmethod
    def _key(cls, uid):
        proc = gpg_run(
            [
                "gpg", "--batch", "--yes", "--pinentry-mode", "loopback",
                "--passphrase", "", "--quick-generate-key", uid, "rsa2048",
                "sign", "0",
            ],
            cls.env,
        )
        assert proc.returncode == 0, proc.stderr
        listing = gpg_run(["gpg", "--batch", "--with-colons", "--fingerprint", uid], cls.env)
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
        proc = gpg_run(args, cls.env)
        assert proc.returncode == 0, proc.stderr
        return proc.stdout

    def _case(self):
        return tempfile.mkdtemp(prefix="release-key-case-", dir=None)

    def test_accepts_a_real_single_uid_export(self):
        proc = run_guard(self._case(), self.primary, self.public, self.env)
        self.assertEqual(proc.returncode, 0, proc.stdout + proc.stderr)
        self.assertIn("verified", proc.stdout)

    def test_rejects_a_plausible_but_wrong_string(self):
        proc = run_guard(self._case(), self.primary, "this is not a key\n", self.env)
        self.assertNotEqual(proc.returncode, 0)
        self.assertIn("KEY-EXPORT-NOT-A-KEY", proc.stdout)

    def test_rejects_a_private_key_block(self):
        proc = run_guard(self._case(), self.primary, self.secret, self.env)
        self.assertNotEqual(proc.returncode, 0)
        self.assertIn("KEY-EXPORT-PRIVATE", proc.stdout)

    def test_rejects_a_two_uid_export(self):
        proc = run_guard(self._case(), self.second, self.public_two, self.env)
        self.assertNotEqual(proc.returncode, 0)
        self.assertIn("KEY-EXPORT-MULTI-UID", proc.stdout)

    def test_rejects_a_mismatched_fingerprint(self):
        proc = run_guard(self._case(), "0" * 40, self.public, self.env)
        self.assertNotEqual(proc.returncode, 0)
        self.assertIn("KEY-EXPORT-FINGERPRINT", proc.stdout)

    def test_rejects_an_empty_export(self):
        proc = run_guard(self._case(), self.primary, "", self.env)
        self.assertNotEqual(proc.returncode, 0)
        self.assertIn("KEY-EXPORT-EMPTY", proc.stdout)

    def test_rejects_a_missing_export(self):
        proc = run_guard(self._case(), self.primary, None, self.env)
        self.assertNotEqual(proc.returncode, 0)
        self.assertIn("KEY-EXPORT-EMPTY", proc.stdout)

    def test_rejects_junk_before_the_armor(self):
        proc = run_guard(self._case(), self.primary, "comment before the key\n" + self.public, self.env)
        self.assertNotEqual(proc.returncode, 0)
        self.assertIn("KEY-EXPORT-NOT-A-KEY", proc.stdout)

    def test_rejects_junk_after_the_armor(self):
        proc = run_guard(self._case(), self.primary, self.public + "junk after the key\n", self.env)
        self.assertNotEqual(proc.returncode, 0)
        self.assertIn("KEY-EXPORT-NOT-A-KEY", proc.stdout)

    def test_rejects_two_armored_blocks(self):
        proc = run_guard(self._case(), self.primary, self.public + self.public, self.env)
        self.assertNotEqual(proc.returncode, 0)
        self.assertIn("KEY-EXPORT-NOT-A-KEY", proc.stdout)


if __name__ == "__main__":
    unittest.main()
