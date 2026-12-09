# 0098 — The review gate's "already published" branch is a checked claim

- **Status:** proposed (lands with the change it describes)
- **Date:** 2026-12-09
- **Decision owner:** Latent Dev, reviewed by `HugoXK-bot`
- **Context:** #607 (from #592)

## Context

`review_gate.py` creates the required `review-gate` check itself, because a
commit comment does not trigger a workflow. `publish_check()` took the newest
same-name run from `/check-runs?...&filter=latest`; when that run already carried
the conclusion and summary this dispatch would publish, it printed a line and
returned 0.

That early return is a statement about one row in the check API, not about what
the merge end accepts. On `cbe934ae` the newest `review-gate` run is SUCCESS in a
COMPLETED/SUCCESS suite, the rollup also says SUCCESS, and three merge attempts
after that success (14:14:14Z, 14:33:39Z, 14:39:24Z) still answered
`405 Required status check "review-gate" is expected`. The script exited 0 while
the merge was blocked, and the log gave no way to tell the two apart.

The cause of that 405 is not known. `#607` records five candidates that the data
already falsified (cancelled suite, run count, app, newest suite contents, a
queued zero-run suite); `#589`, `#595` and `#570` merged with four same-name runs
in a COMPLETED/SUCCESS suite, and `#583` merged while its newest suite held only
`review-gate-runner`. This decision does not pick a cause and must not be read as
one.

## Decision

**1. A hit on the early return is re-read before it is believed.**

When the newest run already matches, the gate re-reads `filter=all` and the
newest run's check suite. If the readback disagrees with the early-return claim,
the run prints an `::error` naming the head, the run id and the suite conclusion,
and exits 1. It does not repaint the check: a conflict is red, not a rewrite.

**2. The readback fails only on differences the check API can show.**

The conditions are falsifiable from the same API the gate already reads:

- `filter=latest` returned a run, but `filter=all` returns no run at all;
- a newer `review-gate` run exists than the one `filter=latest` returned;
- the newest run lives in a CANCELLED or TIMED_OUT suite, which `#572` treats as
  absent at the merge end;
- the newest run names no check suite, so its suite conclusion cannot be read.

A healthy readback keeps the `#215` line and exits 0, so a dispatch loop does not
repaint the same head. A test calls `publish_check()` twice in one process and
asserts exactly one write.

**3. The gate does not probe the merge endpoint.**

A successful probe merges, which a check must never do, and a failed probe is the
only signal that would distinguish `cbe934ae` from a healthy head. The same
reasoning rejects a criterion built on the rollup's aggregate state: a cancelled
`review-gate-runner` makes the rollup FAILURE on heads whose `review-gate` PASS is
valid — open PR #602 has that shape today — and turning the gate red there would
block merges that are otherwise allowed.

**4. Nothing is re-POSTed automatically, and the gate stays required.**

`#607` AC0 shows four existing runs on `cbe934ae` and a fifth `POST` is not
evidence it would help. `review-gate` remains a required context and the
workflow's concurrency is unchanged: this record changes when the script believes
itself finished, not what the merge end protects.

## Alternatives

**Read `mergeStateStatus` and fail when it is `blocked`.** `blocked` is the normal
state while any other required check is pending, so this would fail on healthy
heads; it cannot isolate the missing `review-gate` context after the check API
says SUCCESS.

**Treat a FAILURE rollup as a conflict.** The two cancelled `review-gate-runner`
jobs on `cbe934ae` make the rollup FAILURE, but the same helper noise appears on
heads that merge (#583) and on open PR #602. The aggregate is not the gate.

**Re-POST the check on conflict.** `cbe934ae` already carried four review-gate
runs and still answered 405, so a fifth is not a fix; it would also turn a
dispatch loop into an unbounded writer.

**Move `review-gate` to a job-level concurrency group.** The recorded suite tables
show `#592` and the successfully merged `#583` with the same suite shape, so there
is no asserting difference to justify it. Changing it without that difference is
guessing at a cause the card forbids writing.

## Consequences

- On a head with the `cbe934ae` shape the readback is consistent, the script still
  exits 0, and the merge can still return 405. This decision only guarantees the
  gate does not *silently* call a run published while a check it can see says
  otherwise; it does not remove the 405 or claim to explain it.
- A run in a cancelled suite, or a head where `filter=all` shows a newer run, now
  turns the gate red instead of green. Runs that were already green keep their
  behaviour.
- The check name, the `filter=latest` read and the `#215` early-return log stay
  the same, so existing tests and the branch protection entry are unchanged.

## Risk and rollback

The change is one function plus one optional keyword argument; `main()` is the
only caller that passes `readback=True`, so unit tests that call `publish_check()`
directly keep the previous behaviour. Reverting the commit restores the old early
return without a data or schema migration. It does not touch a frozen path, does
not weaken a hard gate and does not change which verdicts pass.

## Reconsider when

Reopen this record when a head is found where the merge end rejects a run that
this readback calls consistent **and** an assertable difference from a mergeable
head exists. Add that criterion with a test that fails on one head's data and
passes on the other's. Until then, the card's rule stands: no causal sentence
without a discriminator.
