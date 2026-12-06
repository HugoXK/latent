"""Guard the wiring of the required aggregate jobs (#360).

`ci-ok` is the required context, but until this test nothing tied the job's body
to the aggregator: replacing the `run:` block with `exit 0` left a green
`ci-ok`, and the output of `python3 ci_ok.py` was never read by a test. The
`codeql-required` gate has the same shape: its body must invoke
`codeql_required.py` from the base branch (head copy only as bootstrap).

The invocation check is structural, not a substring test: the call must be the
step's last command, or rethrow with `|| exit $?`, so `|| true`, a `;` chain, a
trailing `&` and a preceding `set +e` all fail it.

The checkers are pure functions over the workflow text so a gutted copy can be
built in the test; `CI_YML_PATH` is the workflow this PR ships
(`gate-tests.sh:36`), never the base copy.
"""

from __future__ import annotations

import os
import re
import unittest

import ci_ok

CI_YML = os.environ.get("CI_YML_PATH") or os.path.join(
    os.path.dirname(__file__), "..", "workflows", "ci.yml"
)

JOB_RE = re.compile(r"^  ([A-Za-z0-9_-]+):\s*$")
RUN_RE = re.compile(r"^\s+run:\s*\|")
ALWAYS_IF_RE = re.compile(
    r"^\s*if:\s*(?:\$\{\{\s*)?always\(\)\s*(?:\}\})?\s*$"
)
BARE_COMMAND_RE = re.compile(r"^(?:exit\s+0|true)$")
STATUS_RETHROW_RE = re.compile(r"^\|\|\s*exit\s+\$\?$")
SET_PLUS_E_RE = re.compile(r"\bset\s+\+\w*e\w*\b|\bset\s+\+o\s+errexit\b")
INVOCATION = 'python3 "$script"'


def _read_workflow() -> str:
    with open(CI_YML, encoding="utf-8") as fh:
        return fh.read()


def _job_lines(text: str, job: str) -> list[str] | None:
    """Return the lines of one job block, or None when the job is absent."""
    lines = text.splitlines()
    start = None
    for index, line in enumerate(lines):
        if line == f"  {job}:":
            start = index
            break
    if start is None:
        return None
    end = len(lines)
    for index in range(start + 1, len(lines)):
        if JOB_RE.match(lines[index]):
            end = index
            break
    return lines[start:end]


def _run_lines(block: list[str]) -> list[str] | None:
    """Return the body of the job's `run: |` block, or None when absent."""
    start = None
    for index, line in enumerate(block):
        if RUN_RE.match(line):
            start = index
            break
    if start is None:
        return None
    body: list[str] = []
    for line in block[start + 1 :]:
        stripped = line.strip()
        indent = len(line) - len(line.lstrip())
        if stripped and indent <= 6:
            break
        body.append(line)
    return body


def _needs_set(block: list[str]) -> set[str] | None:
    """Return the set of job ids named by `needs:`, or None when absent."""
    for index, line in enumerate(block):
        match = re.match(r"^\s*needs:\s*(.*)$", line)
        if not match:
            continue
        rest = match.group(1).strip()
        if rest.startswith("[") and rest.endswith("]"):
            return {item.strip() for item in rest[1:-1].split(",") if item.strip()}
        if rest:
            return {rest}
        values: set[str] = set()
        for following in block[index + 1 :]:
            item = re.match(r"^\s*-\s*(\S+)\s*$", following)
            if not item:
                break
            values.add(item.group(1))
        return values
    return None


def _strip_comment(line: str) -> str:
    """Return `line` without a trailing shell comment.

    `#` starts a comment only at the start of a word and outside quotes, so a
    quoted `#` and the `${{ ... }}` form are left alone.
    """
    quote = None
    for index, char in enumerate(line):
        if quote is not None:
            if char == quote:
                quote = None
            continue
        if char in ("'", '"'):
            quote = char
            continue
        if char == "#" and (index == 0 or line[index - 1].isspace()):
            return line[:index]
    return line


def _commands(run: list[str]) -> list[tuple[str, str | None]]:
    """Split a run body into (command, terminator) pairs.

    The shell ends one command and starts the next at `;`, `&&` and a lone `&`
    (background); `||` stays inside its command because it decides that
    command's status. Separators inside quotes do not split. The terminator of
    the last command is None.
    """
    text = "\n".join(_strip_comment(line) for line in run)
    commands: list[tuple[str, str | None]] = []
    current: list[str] = []

    def flush(terminator: str | None) -> None:
        command = "".join(current).strip()
        current.clear()
        if command:
            commands.append((command, terminator))

    quote = None
    index = 0
    while index < len(text):
        char = text[index]
        if quote is not None:
            current.append(char)
            if char == quote:
                quote = None
            index += 1
            continue
        if char in ("'", '"'):
            quote = char
            current.append(char)
            index += 1
            continue
        if char == "\\" and index + 1 < len(text):
            current.append(text[index : index + 2])
            index += 2
            continue
        if char == ";":
            flush(";")
            index += 1
            continue
        if char == "&":
            if text.startswith("&&", index):
                flush("&&")
                index += 2
            else:
                flush("&")
                index += 1
            continue
        if char == "\n":
            flush("\n")
            index += 1
            continue
        current.append(char)
        index += 1
    flush(None)
    return commands


def _check_invocation(
    prefix: str,
    block: list[str],
    script_name: str,
    problems: list[str],
) -> None:
    """Assert the run block invokes the gate script and keeps its status.

    A substring test is not enough: `|| true`, a `;` chain, a background `&`
    and a preceding `set +e` all reach the script and still report green. So
    the call has to be the last command of the step, or rethrow with
    `|| exit $?`, and nothing may turn `set -e` off.
    """
    run = _run_lines(block)
    commands = _commands(run or [])
    texts = [command for command, _ in commands]
    calls = [
        index
        for index, text in enumerate(texts)
        if text.split()[:1] == ["python3"] and INVOCATION in text
    ]
    if not calls:
        problems.append(f"{prefix}: run block does not invoke {script_name}")
        return

    assignments = {
        side: re.compile(
            rf"script\s*=\s*[\"']?{side}/\.github/scripts/{re.escape(script_name)}"
            r"(?:[\"']|\s|$)"
        )
        for side in ("base", "head")
    }
    if not all(
        any(pattern.search(text) for text in texts)
        for pattern in assignments.values()
    ):
        problems.append(
            f"{prefix}: run block is missing the base-first/head-fallback assignments"
        )
    if any(BARE_COMMAND_RE.match(text) for text in texts):
        problems.append(f"{prefix}: run block contains a bare exit 0/true line")
    if any(SET_PLUS_E_RE.search(text) for text in texts):
        problems.append(f"{prefix}: run block disables `set -e`")

    for index in calls:
        command, terminator = commands[index]
        if index != len(commands) - 1:
            problems.append(
                f"{prefix}: run block runs another command after {script_name}"
            )
        if terminator == "&":
            problems.append(
                f"{prefix}: run block backgrounds {script_name} and never waits"
            )
        elif terminator in (";", "&&"):
            problems.append(
                f"{prefix}: run block does not end with {script_name}"
            )
        tail = command.split(INVOCATION, 1)[1].strip()
        if tail and not STATUS_RETHROW_RE.match(tail):
            problems.append(
                f"{prefix}: run block discards {script_name}'s exit status (`{tail}`)"
            )


def check_ci_ok(text: str) -> tuple[bool, list[str]]:
    """Return (ok, problems) for the `ci-ok` job in the workflow text."""
    problems: list[str] = []
    block = _job_lines(text, "ci-ok")
    if block is None:
        return False, ["ci-ok: job is missing"]
    if not any(re.match(r"^\s*name:\s*ci-ok\s*$", line) for line in block):
        problems.append("ci-ok: name is not `ci-ok`")
    if not any(ALWAYS_IF_RE.match(line) for line in block):
        problems.append("ci-ok: if is not `always()`")
    if _needs_set(block) != set(ci_ok.REQUIRED_JOBS):
        problems.append("ci-ok: needs does not equal ci_ok.REQUIRED_JOBS")
    if any(
        re.match(r"^\s*continue-on-error:\s*true\b", line) for line in block
    ):
        problems.append("ci-ok: continue-on-error: true")
    _check_invocation("ci-ok", block, "ci_ok.py", problems)
    return not problems, problems


def check_codeql_required(text: str) -> tuple[bool, list[str]]:
    """Return (ok, problems) for the `codeql-required` job in the text."""
    problems: list[str] = []
    block = _job_lines(text, "codeql-required")
    if block is None:
        return False, ["codeql-required: job is missing"]
    if not any(
        re.match(r"^\s*name:\s*codeql-required\s*$", line) for line in block
    ):
        problems.append("codeql-required: name is not `codeql-required`")
    if any(
        re.match(r"^\s*continue-on-error:\s*true\b", line) for line in block
    ):
        problems.append("codeql-required: continue-on-error: true")
    _check_invocation(
        "codeql-required", block, "codeql_required.py", problems
    )
    return not problems, problems


def _replace_run(text: str, job: str, body: list[str]) -> str:
    """Replace the `run: |` body of one job with `body` lines."""
    lines = text.splitlines()
    block = _job_lines(text, job)
    if block is None:
        raise AssertionError(f"job {job} is missing")
    start = lines.index(block[0])
    run_at = None
    for offset, line in enumerate(block):
        if RUN_RE.match(line):
            run_at = start + offset
            break
    if run_at is None:
        raise AssertionError(f"job {job} has no run block")
    end = run_at + 1
    while end < len(lines):
        stripped = lines[end].strip()
        indent = len(lines[end]) - len(lines[end].lstrip())
        if stripped and indent <= 6:
            break
        end += 1
    return "\n".join(lines[: run_at + 1] + body + lines[end:]) + "\n"


def gut_ci_ok(text: str) -> str:
    """Replace the `ci-ok` run body with a bare `exit 0` (the bypass)."""
    return _replace_run(text, "ci-ok", ["          exit 0"])


def gut_codeql_required(text: str) -> str:
    """Replace the `codeql-required` run body with a bare `exit 0`."""
    return _replace_run(text, "codeql-required", ["          exit 0"])


class RealWorkflowTests(unittest.TestCase):
    def test_the_shipped_ci_ok_block_invokes_the_aggregator(self) -> None:
        ok, problems = check_ci_ok(_read_workflow())
        self.assertTrue(ok, problems)

    def test_the_shipped_codeql_required_block_invokes_the_script(self) -> None:
        ok, problems = check_codeql_required(_read_workflow())
        self.assertTrue(ok, problems)


class GuttedCiOkTests(unittest.TestCase):
    def test_a_gutted_ci_ok_block_is_rejected(self) -> None:
        ok, problems = check_ci_ok(gut_ci_ok(_read_workflow()))
        self.assertFalse(ok)
        self.assertEqual(problems, ["ci-ok: run block does not invoke ci_ok.py"])

    def test_a_missing_assignment_is_rejected(self) -> None:
        text = _replace_run(
            _read_workflow(), "ci-ok", ['          python3 "$script"']
        )
        ok, problems = check_ci_ok(text)
        self.assertFalse(ok)
        self.assertIn(
            "ci-ok: run block is missing the base-first/head-fallback assignments",
            problems,
        )

    def test_a_bare_exit_after_the_invocation_is_rejected(self) -> None:
        text = _replace_run(
            _read_workflow(),
            "ci-ok",
            [
                '          script="base/.github/scripts/ci_ok.py"',
                '          script="head/.github/scripts/ci_ok.py"',
                '          python3 "$script"',
                "          exit 0",
            ],
        )
        ok, problems = check_ci_ok(text)
        self.assertFalse(ok)
        self.assertIn("ci-ok: run block contains a bare exit 0/true line", problems)

    def test_dropping_a_job_from_needs_is_rejected(self) -> None:
        text = _read_workflow().replace(
            "needs: [spec, node, gate-tests, codeql-required]",
            "needs: [spec, node, gate-tests]",
        )
        ok, problems = check_ci_ok(text)
        self.assertFalse(ok)
        self.assertIn("ci-ok: needs does not equal ci_ok.REQUIRED_JOBS", problems)

    def test_continue_on_error_is_rejected(self) -> None:
        text = _read_workflow().replace(
            "  ci-ok:\n    name: ci-ok",
            "  ci-ok:\n    name: ci-ok\n    continue-on-error: true",
        )
        ok, problems = check_ci_ok(text)
        self.assertFalse(ok)
        self.assertIn("ci-ok: continue-on-error: true", problems)


class GuttedCodeqlRequiredTests(unittest.TestCase):
    def test_a_gutted_codeql_required_block_is_rejected(self) -> None:
        ok, problems = check_codeql_required(gut_codeql_required(_read_workflow()))
        self.assertFalse(ok)
        self.assertEqual(
            problems,
            ["codeql-required: run block does not invoke codeql_required.py"],
        )


STANDARD_CI_OK_BODY = [
    '          script="base/.github/scripts/ci_ok.py"',
    '          if [ ! -f "$script" ]; then',
    '            echo "bootstrap: base has no $script; using the head copy"',
    '            script="head/.github/scripts/ci_ok.py"',
    "          fi",
]


def _ci_ok_with(final_lines: list[str]) -> str:
    """Return the workflow with `ci-ok`'s body set to a known base-first
    preamble followed by `final_lines`."""
    return _replace_run(
        _read_workflow(), "ci-ok", STANDARD_CI_OK_BODY + final_lines
    )


class DiscardedStatusTests(unittest.TestCase):
    """A body that invokes the script and then throws its status away fails.

    These are the five shell spellings that reach `python3 "$script"` and
    discard its exit code without deleting any literal this file looked for.
    """

    CASES = {
        "or-true": ['          python3 "$script" || true'],
        "or-colon": ['          python3 "$script" || :'],
        "semicolon-true": ['          python3 "$script"; true'],
        "background": ['          python3 "$script" &'],
        "set-plus-e": ['          set +e', '          python3 "$script"'],
    }

    def test_each_status_discarding_body_is_rejected(self) -> None:
        for name, final in self.CASES.items():
            with self.subTest(case=name):
                ok, problems = check_ci_ok(_ci_ok_with(final))
                self.assertFalse(ok, problems)

    def test_an_explicit_status_rethrow_is_accepted(self) -> None:
        ok, problems = check_ci_ok(
            _ci_ok_with(['          python3 "$script" || exit $?'])
        )
        self.assertTrue(ok, problems)

    def test_an_echoed_invocation_is_not_an_invocation(self) -> None:
        text = _ci_ok_with(
            ["""          echo 'python3 "$script"'"""]
        )
        ok, problems = check_ci_ok(text)
        self.assertFalse(ok)
        self.assertIn("ci-ok: run block does not invoke ci_ok.py", problems)

    def test_a_body_that_runs_on_after_the_invocation_is_rejected(self) -> None:
        ok, problems = check_ci_ok(
            _ci_ok_with(['          python3 "$script"', "          echo done"])
        )
        self.assertFalse(ok)
        self.assertIn(
            "ci-ok: run block runs another command after ci_ok.py", problems
        )


class SpellingTests(unittest.TestCase):
    """Equivalent spellings must be accepted, or the guard fails closed on
    formatting rather than on behaviour."""

    def test_the_expression_form_of_always_is_accepted(self) -> None:
        text = _read_workflow().replace(
            "  ci-ok:\n    name: ci-ok\n    if: always()",
            "  ci-ok:\n    name: ci-ok\n    if: ${{ always() }}",
            1,
        )
        ok, problems = check_ci_ok(text)
        self.assertTrue(ok, problems)

    def test_unquoted_script_assignments_are_accepted(self) -> None:
        text = _ci_ok_with(['          python3 "$script"'])
        for side in ("base", "head"):
            quoted = f'script="{side}/.github/scripts/ci_ok.py"'
            unquoted = f"script={side}/.github/scripts/ci_ok.py"
            self.assertIn(quoted, text)
            text = text.replace(quoted, unquoted, 1)
        ok, problems = check_ci_ok(text)
        self.assertTrue(ok, problems)


if __name__ == "__main__":
    unittest.main()
