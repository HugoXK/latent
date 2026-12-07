# 0084 — A review-gate run fails when it posts no check

## Decision

`publish_check` re-reads the head after writing and exits 1 when the conclusion it
decided is absent there. A skipped dispatch prints the full sha, check id and
update time. `review_gate_freshness.py` exits 1 when the newest successful
`schedule` run is older than `MAX_AGE_MINUTES` (45). `evaluate()` and the
PASS/BLOCKED → success/failure mapping are unchanged.

## Context

A `workflow_dispatch` completed success on 2026-11-30 having posted no check: the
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
reports it. A write response with no `id` warns instead of verifying: the real API
always returns one, and the escape keeps base-branch doubles that model writes as
`{}` from failing on behaviour they do not exercise.

## Revisit

If the re-read proves slow on a busy head, cache by check id rather than dropping
the verification.
