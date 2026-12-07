"""The two key-export guard decisions a real `gpg` cannot produce (#230).

`test_release_key_guard.py` drives the guard with real keys, so it can never see a
UID-less listing (`gpg` refuses to export one) or a lower-case, space-grouped
`fpr` (today's `gpg` emits upper-case hex). Both decisions are still security
decisions: the no-UID branch must refuse, and the fingerprint comparison must not
depend on gpg's output form. This file puts a `gpg` stub first on PATH and drives
the same guard block the workflow ships; only `--with-colons` is faked, and every
armor check still runs against the asset on disk.
"""

from __future__ import annotations

import os
import re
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

ARMOR = (
    "-----BEGIN PGP PUBLIC KEY BLOCK-----\n"
    "\n"
    "mQENBGZ0ZXN0Cg\n"
    "-----END PGP PUBLIC KEY BLOCK-----\n"
)


def guard_source() -> str:
    with open(WORKFLOW, encoding="utf-8") as handle:
        text = handle.read()
    match = re.search(re.escape(BEGIN) + r"\n(.*?)" + re.escape(END), text, re.S)
    assert match, "the key-export guard markers are missing from release.yml"
    lines = []
    for line in match.group(1).splitlines():
        lines.append(line[10:] if line.startswith(" " * 10) else line.lstrip())
    return "set -euo pipefail\n" + "\n".join(lines) + "\n"


def fpr_line(fingerprint: str) -> str:
    return "fpr:::::::::" + fingerprint + ":"


def uid_line() -> str:
    return "uid:u::::1700000000::" + "b" * 40 + "::Latent Release <release@latent.invalid>:"


def run_guard(fingerprint: str, listing: str) -> subprocess.CompletedProcess:
    workdir = tempfile.mkdtemp(prefix="release-key-fixture-")
    with open(os.path.join(workdir, ASSET), "w", encoding="utf-8") as handle:
        handle.write(ARMOR)
    stub = os.path.join(workdir, "gpg")
    with open(stub, "w", encoding="utf-8") as handle:
        handle.write("#!/bin/sh\ncat >/dev/null\ncat <<'LISTING'\n" + listing + "LISTING\n")
    os.chmod(stub, 0o755)
    with open(os.path.join(workdir, "guard.sh"), "w", encoding="utf-8") as handle:
        handle.write(guard_source())
    return subprocess.run(
        ["bash", "guard.sh"],
        cwd=workdir,
        env={
            **os.environ,
            "RELEASE_GPG_FINGERPRINT": fingerprint,
            "PATH": workdir + os.pathsep + os.environ.get("PATH", ""),
        },
        capture_output=True,
        text=True,
    )


FINGERPRINT = "EB10FAA2C8415C18EB47CE399B8DC5FC8C50213E"


class FixtureListingTests(unittest.TestCase):
    def test_a_listing_with_no_uid_is_refused(self) -> None:
        proc = run_guard(FINGERPRINT, fpr_line(FINGERPRINT) + "\n")
        self.assertNotEqual(proc.returncode, 0, proc.stdout + proc.stderr)
        self.assertIn("KEY-EXPORT-NO-UID", proc.stdout)

    def test_one_uid_does_not_trip_the_no_uid_branch(self) -> None:
        proc = run_guard(FINGERPRINT, fpr_line(FINGERPRINT) + "\n" + uid_line() + "\n")
        self.assertEqual(proc.returncode, 0, proc.stdout + proc.stderr)
        self.assertNotIn("KEY-EXPORT-NO-UID", proc.stdout)

    def test_a_lower_case_space_grouped_fpr_is_normalised_on_both_sides(self) -> None:
        grouped = " ".join(
            FINGERPRINT[i : i + 4].lower() for i in range(0, len(FINGERPRINT), 4)
        )
        proc = run_guard(FINGERPRINT, fpr_line(grouped) + "\n" + uid_line() + "\n")
        self.assertEqual(proc.returncode, 0, proc.stdout + proc.stderr)
        self.assertIn("release key verified", proc.stdout)
        self.assertNotIn("KEY-EXPORT-FINGERPRINT", proc.stdout)


if __name__ == "__main__":
    unittest.main()
