"""Behaviour tests for the shell guards in `.github/workflows/release.yml`.

Why these tests execute the workflow instead of reading it
----------------------------------------------------------
The trap on the signing key and the draft refusal were pinned by their
sentences: a substring check on the trap line (`tests/test_signed_tag.py:241`)
and `assertIn` on the refusal message. Deleting `` TERM INT HUP`` from the trap,
or wrapping the refusal in ``if false``, left the suite green. A guard that
cannot be reddened by disabling it is documentation with a test's name on it.

How
---
`step_script()` extracts a step's `run: |` block from the workflow itself, so the
harness cannot drift from the workflow, and each test runs that block in a
throwaway directory with `git`, `gpg`, `gh` and `pnpm` replaced by shell stubs on
`PATH`. No network, no real key material, no signing.

Honest limit of the signal test (measured on this host, 2026-11-30)
-------------------------------------------------------------------
An `EXIT`-only trap also removed the key file when the *process group* received
`TERM`. So "the three signals are required for the cleanup" is an overclaim and
is **not** asserted here. For `TERM`, `INT` and `HUP` this test asserts:

* the step exits through its trap — status ``128 + n`` — rather than being killed
  by the signal (a negative status); an untrapped signal is what stops a cleanup
  from running deterministically;
* the `mktemp` key file is gone afterwards (`TMPDIR` is the test's own directory,
  so the file is observable after the step dies);
* no tag push was recorded by the `git` stub.

Deleting the trap line altogether reddens the key-file assertion; deleting only
`` TERM INT HUP`` reddens the exit-status assertion, in all three cases.

The refusal test runs the publish step with `gh release view` reporting an
existing **draft** and asserts the process's own exit status (1) and its stderr
(`RELEASE-EXISTS-DRAFT`). Wrapping the guard in ``if false`` lets the step reach
`gh release create`, so both assertions fail.

Both tests read the workflow through `REPO_ROOT`, which `gate-tests.sh` exports;
they must not resolve the repository relative to `__file__`, because the gate
harness runs them from a flat temp directory.
"""

from __future__ import annotations

import json
import os
import re
import shutil
import signal
import subprocess
import tempfile
import time
import unittest
from pathlib import Path

REPO_ROOT = Path(os.environ.get("REPO_ROOT", Path(__file__).resolve().parents[2]))
WORKFLOW = REPO_ROOT / ".github/workflows/release.yml"

STEP_HEADER_RE = re.compile(r"^      - name: (?P<name>.+)$")
RUN_BLOCK_RE = re.compile(r"^        run: \|$")
BODY_INDENT = "          "

SIGN_STEP = "Create or reuse a signed tag"
PUBLISH_STEP = "Build the SBOM, archive and release"

SIGNALS = {"TERM": signal.SIGTERM, "INT": signal.SIGINT, "HUP": signal.SIGHUP}


def step_script(name: str) -> str:
    """Return a workflow step's `run: |` block, dedented, from the live file."""
    lines = WORKFLOW.read_text(encoding="utf-8").splitlines()
    start = None
    for index, line in enumerate(lines):
        match = STEP_HEADER_RE.match(line)
        if match and match.group("name").strip() == name:
            start = index
            break
    if start is None:
        raise AssertionError(f"step {name!r} not found in {WORKFLOW}")

    run_at = None
    for index in range(start + 1, len(lines)):
        line = lines[index]
        if line.startswith("      - "):
            break
        if RUN_BLOCK_RE.match(line):
            run_at = index
            break
    if run_at is None:
        raise AssertionError(f"step {name!r} has no 'run: |' block")

    body: list[str] = []
    for line in lines[run_at + 1 :]:
        if line.strip() and not line.startswith(BODY_INDENT):
            break
        body.append(line)
    while body and not body[-1].strip():
        body.pop()
    if not body:
        raise AssertionError(f"step {name!r} has an empty run block")

    indent = min(len(line) - len(line.lstrip()) for line in body if line.strip())
    return "\n".join(line[indent:] for line in body) + "\n"


EXPRESSION_RE = re.compile(r"\$\{\{[^}]*\}\}")


def expand(script: str) -> str:
    """Substitute the workflow expressions a runner would expand before bash.

    Without this, `"${{ needs.verify.outputs.sha }}"` reaches bash as a bad
    substitution and turns every run into a noisy, half-executed one.
    """
    script = script.replace("${{ needs.verify.outputs.sha }}", "0" * 40)
    return EXPRESSION_RE.sub("", script)


def write_stub(directory: Path, name: str, body: str) -> None:
    path = directory / name
    path.write_text("#!/bin/sh\nset -u\n" + body, encoding="utf-8")
    path.chmod(0o755)


def spawn(script: str, cwd: Path, env: dict[str, str]) -> subprocess.Popen:
    """Start the step in its own process group (``setsid`` when available)."""
    kwargs = dict(
        cwd=str(cwd),
        env=env,
        stdin=subprocess.DEVNULL,
        stdout=subprocess.PIPE,
        stderr=subprocess.PIPE,
        text=True,
    )
    if shutil.which("setsid"):
        # The card's preferred path: setsid makes the step the leader of a new
        # session, so a signal aimed at the group reaches the whole tree.
        return subprocess.Popen(["setsid", "bash", "-c", script], **kwargs)
    return subprocess.Popen(
        ["bash", "-c", script], start_new_session=True, **kwargs
    )


def wait_for(path: Path, proc: subprocess.Popen, seconds: float = 20.0) -> None:
    deadline = time.monotonic() + seconds
    while time.monotonic() < deadline:
        if path.exists():
            return
        if proc.poll() is not None:
            out, err = proc.communicate()
            raise AssertionError(
                f"the step exited ({proc.returncode}) before reaching the marker "
                f"{path.name}\nstdout:\n{out}\nstderr:\n{err}"
            )
        time.sleep(0.02)
    raise AssertionError(f"the step never reached {path.name}")


class ProcessGroupSignalTest(unittest.TestCase):
    """A signal delivered to the process group must run the key-file cleanup."""

    @classmethod
    def setUpClass(cls) -> None:
        cls.script = expand(step_script(SIGN_STEP))

    def run_step(self, sig_name: str) -> tuple[int, str, list[str], Path]:
        work = Path(tempfile.mkdtemp(prefix=f"release-signal-{sig_name.lower()}-"))
        self.addCleanup(shutil.rmtree, work, True)
        bin_dir = work / "bin"
        bin_dir.mkdir()
        key_tmp = work / "tmp"
        key_tmp.mkdir()
        record = work / "git.log"
        record.write_text("", encoding="utf-8")
        importing = work / "gpg-importing"

        write_stub(
            bin_dir,
            "git",
            'printf "%s\\n" "$*" >> "$RECORD"\n'
            'case "$1" in\n'
            "  ls-remote) exit 1 ;;\n"
            "esac\n"
            "exit 0\n",
        )
        write_stub(
            bin_dir,
            "gpg",
            'case "$*" in\n'
            "  *--import*)\n"
            '    : > "$IMPORTING"\n'
            "    sleep 60\n"
            "    ;;\n"
            "  *--export*)\n"
            '    echo "-----BEGIN PGP PUBLIC KEY BLOCK-----"\n'
            "    ;;\n"
            "  *--fingerprint*)\n"
            '    echo "fpr:::::::::0123456789ABCDEF0123456789ABCDEF01234567:"\n'
            "    ;;\n"
            "esac\n"
            "exit 0\n",
        )

        env = dict(os.environ)
        env.update(
            PATH=f"{bin_dir}{os.pathsep}{env['PATH']}",
            TMPDIR=str(key_tmp),
            VERSION="9.9.9",
            RELEASE_SHA="0" * 40,
            RELEASE_GPG_PRIVATE_KEY="placeholder-private-key",
            RELEASE_GPG_FINGERPRINT="0123456789ABCDEF0123456789ABCDEF01234567",
            RECORD=str(record),
            IMPORTING=str(importing),
        )

        proc = spawn(self.script, work, env)
        self.addCleanup(lambda: proc.poll() is None and proc.kill())
        wait_for(importing, proc)

        pgid = os.getpgid(proc.pid)
        self.assertNotEqual(pgid, os.getpgid(0), "the step shares this test's group")
        os.killpg(pgid, SIGNALS[sig_name])
        try:
            status = proc.wait(timeout=30)
        except subprocess.TimeoutExpired:
            proc.kill()
            self.fail(f"{sig_name} did not stop the step")
        out, err = proc.communicate()
        pushed = [line for line in record.read_text().splitlines() if line.startswith("push")]
        return status, out + err, pushed, key_tmp

    def check(self, sig_name: str) -> None:
        expected = 128 + int(SIGNALS[sig_name])
        status, output, pushed, key_tmp = self.run_step(sig_name)

        # Deleting the trap line leaves the key file behind: nothing runs the
        # cleanup when the shell dies from the signal.
        self.assertEqual(
            list(key_tmp.iterdir()),
            [],
            f"{sig_name}: the key file was not removed\n{output}",
        )
        # Deleting only ` TERM INT HUP` leaves the shell killed by the signal, so
        # the status is negative instead of `128 + n`: the cleanup path is not
        # entered in the orderly way the trap exists to provide.
        self.assertEqual(
            status,
            expected,
            f"{sig_name}: a trapped signal exits with {expected}, an untrapped one "
            f"kills the shell (negative status); got {status}\n{output}",
        )
        self.assertEqual(
            pushed,
            [],
            f"{sig_name}: the step pushed a tag after the signal\n{output}",
        )

    def test_signal_term_to_the_process_group_removes_the_key(self) -> None:
        self.check("TERM")

    def test_signal_int_to_the_process_group_removes_the_key(self) -> None:
        self.check("INT")

    def test_signal_hup_to_the_process_group_removes_the_key(self) -> None:
        self.check("HUP")


class PublishOrderTest(unittest.TestCase):
    def test_the_publish_step_verifies_before_it_attests(self) -> None:
        step = expand(step_script(PUBLISH_STEP))
        self.assertLess(step.index("--verify sbom.json"), step.index("git archive"))
        self.assertLess(step.index("--sha256sums"), step.index("gh release upload"))
        self.assertIn('--sha256sums "latent-$VERSION.tar.gz" sbom.json', step)


class DraftRefusalTest(unittest.TestCase):
    """An existing draft must fail the publish step by name, not be re-created."""

    @classmethod
    def setUpClass(cls) -> None:
        cls.script = expand(step_script(PUBLISH_STEP))

    def test_draft_refusal_of_an_existing_draft(self) -> None:
        version = "9.9.9"
        work = Path(tempfile.mkdtemp(prefix="release-draft-"))
        self.addCleanup(shutil.rmtree, work, True)

        scripts = work / ".github" / "scripts"
        scripts.mkdir(parents=True)
        for name in ("release.py", "sbom.py"):
            shutil.copy2(REPO_ROOT / ".github/scripts" / name, scripts / name)
        (work / "CHANGELOG.md").write_text(
            f"# Changelog\n\n## [{version}] - 2026-11-30\n\n- a test release\n",
            encoding="utf-8",
        )
        (work / "package.json").write_text(
            json.dumps({"name": "latent", "version": version}), encoding="utf-8"
        )
        (work / "changelog.d").mkdir()

        bin_dir = work / "bin"
        bin_dir.mkdir()
        gh_record = work / "gh.log"
        gh_record.write_text("", encoding="utf-8")
        write_stub(
            bin_dir,
            "gh",
            'printf "%s\\n" "$*" >> "$GH_RECORD"\n'
            'case "$*" in\n'
            '  *"release view"*)\n'
            '    echo "true"\n'
            "    ;;\n"
            "esac\n"
            "exit 0\n",
        )
        write_stub(bin_dir, "git", "exit 0\n")
        write_stub(bin_dir, "pnpm", "echo '[]'\n")

        env = dict(os.environ)
        env.update(
            PATH=f"{bin_dir}{os.pathsep}{env['PATH']}",
            GH_TOKEN="placeholder-token",
            VERSION=version,
            FLAGS="--latest",
            GH_RECORD=str(gh_record),
        )

        proc = spawn(self.script, work, env)
        out, err = proc.communicate(timeout=120)
        calls = gh_record.read_text().splitlines()

        # Wrapping the guard in `if false` lets the step continue to
        # `gh release create`, so both of these fail on the mutation.
        self.assertEqual(
            proc.returncode,
            1,
            f"an existing draft must exit 1, got {proc.returncode}\n"
            f"stdout:\n{out}\nstderr:\n{err}\ncalls:\n" + "\n".join(calls),
        )
        self.assertIn(
            "RELEASE-EXISTS-DRAFT",
            out + err,
            f"the refusal must name itself on the process's stderr\n"
            f"stdout:\n{out}\nstderr:\n{err}",
        )
        self.assertFalse(
            [call for call in calls if "release create" in call],
            "the step tried to create a release over the existing draft:\n"
            + "\n".join(calls),
        )


if __name__ == "__main__":
    unittest.main()
