# 0085 — A review-gate run fails when it posts no check

## Decision

`publish_check` re-reads the head after writing and exits 1 when the conclusion it
decided is absent there. A skipped dispatch prints the full sha, check id and
update time. `review_gate_freshness.py` exits 1 when the newest successful
`schedule` run is older than `MAX_AGE_MINUTES` (45). `evaluate()` and the
PASS/BLOCKED → success/failure mapping are unchanged. A write response without
an `id` is unverifiable and exits 1; `require_id=False` exists only for test
doubles, and no production caller passes it.

## Context

A `workflow_dispatch` completed success on 2026-11-30 having posted no check (`#215`): the
skip path returned early on a matching check, so "did nothing" and "did the right
thing" were the same log line. The `*/10` schedule fired twice in a day — GitHub
throttles an idle schedule — and nothing noticed.

## Options

1. Log more in the skip branch — fixes the silence, not the exit code.
2. Assert freshness inside the workflow — a workflow that stops firing cannot
   assert its own absence.
3. Fail the run when the check is not on the head, plus a script that reads the
   schedule from outside — chosen.

## Consequences

A dispatch that posts nothing is a red run, and a dead schedule has a command that
reports it. A write response with no `id` is a red run too: the run cannot name
what it wrote, so it does not report success. `require_id` exists only for a test
double that models a write as `{}`; no production caller passes it, so a live
dispatch has no success-without-verification branch to reach.

## Revisit

If the re-read proves slow on a busy head, cache by check id rather than dropping
the verification.

## Test-double correction

`test_review_gate_dismissal.py` is a base test whose fake API models a check
write as `{}`. Under this record that response is unverifiable, so the fake no
longer models a write: it returns the row's `id`, and the next read of the head
shows the conclusion that write gave it. Editing a base gate test is refused by
`test-integrity.sh` unless the change is registered, so this record names the
file and `#215`, and `.github/agent/test-corrections.txt` carries the line. The
pinned expectation this corrects is "a `{}` write is accepted"; the file keeps
all four test methods and all five assertions.
