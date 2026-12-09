# 0045 — Make the gate's own publisher and schedule observable

- Status: proposed
- Date: 2026-12-04
- Decision owner: Latent Lead (CI trust), on the Chief's instruction of 2026-12-04
- Context issue: #215

## Context

`review-gate` is the approval check, and today it cannot say what it did. Every
`file:line` below was read at `0e209fc` (main, 2026-12-04).

1. `publish_check` (`.github/scripts/review_gate.py:807-873`, repointed after
   `#607`; the paragraph describes `0e209fc`) returns early at `:835-852` when a
   completed `review-gate` check on the same head already carries
   the same conclusion and summary, and prints only
   `review-gate: <sha7> already <conclusion>` — no check id, no timestamp, no run
   link. A dispatch that succeeds and writes nothing, and a dispatch that found the
   work already done, produce the same line. On 2026-11-30 run `46327112478`
   completed green on `pr=213` without creating a check, and there was no way to
   tell that from a no-op.
2. The `*/10` schedule (`.github/workflows/review-gate.yml:19`, `cron`) is throttled by GitHub when the repo is
   idle: `event=schedule` runs for `review-gate` show `2026-11-29T15:40:16Z` then
   `2026-11-29T22:17:00Z`, a 6h37m gap, and nothing in the workflow notices.
3. Consequence observed once: a pull request whose head carried a green
   `review-gate` was refused by the merge API with `Required status check
   "review-gate" is expected` for ~8 minutes, and re-dispatching could not clear it
   because of (1).

Doing nothing keeps the cost where it is now: every reader re-derives the same two
facts by hand, and a dispatch result is not evidence.

## Decision

The diff is observability. `evaluate()` and the conclusion `publish_check()` writes
stay byte-for-byte the same contract.

**D1 — the skip line names the check.** The early return prints
`review-gate: already <conclusion> at <full sha> (check id <id>, updated <iso>)`,
and the create/patch paths append ` (check id <id>)` to their existing line. The
formatter is a pure function so the assertion is a unit test, not a log scrape. A
reader can now tell "wrote nothing, reuse check 12345 from 18:17:16Z" from "nothing
happened".

**D2 — staleness is a command, not a claim.** New
`.github/scripts/review_gate_freshness.py` reads
`GET /repos/{repo}/actions/workflows/review-gate.yml/runs?event=schedule` and:

- newest successful scheduled run younger than `MAX_AGE_MINUTES` (default 45) →
  print `review-gate freshness: ok (<n>m ago, run <id>)`, exit 0;
- older, or no successful scheduled run recorded →
  `review-gate freshness: stale — last successful schedule <iso> (<n>m ago) exceeds <N>m`,
  exit 1.

`review-gate.yml` gains one `if: github.event_name == 'schedule'` step that runs it,
so a scheduled run that has drifted is red on itself. The same command is the
acceptance a reviewer runs by hand.

**D3 — no behaviour change is tested, not promised.** `test_review_gate.py` gains a
golden assertion on the `POST /check-runs` payload (name, `head_sha`, `status`,
`conclusion`, `output.title`, `output.summary`) for a PASS and for a BLOCKED input,
so any future edit that changes what a pull request receives fails a test.

## Alternatives

- **Print nothing, read the UI.** Rejected: that is today, and it produced the 8
  minutes of unexplained merge refusal.
- **Raise the schedule to `*/5`.** Rejected: GitHub throttles by idleness, not by
  declared frequency; a faster cron buys silence, not freshness.
- **Have `publish_check()` refuse to return early.** Rejected: it would post a
  second check per verdict and change what reviewers see — D3 forbids it.
- **Alert on staleness instead of a command.** Rejected for this card: an alert
  channel is a new secret, a new owner and a new failure mode; a command that goes
  red on a 6h-old schedule is the smallest thing that can be checked.

## Consequences

- A suppressed check write now leaves an identifiable trail (check id + timestamp),
  so "did the dispatch do anything" stops being a re-derivation.
- A throttled schedule cannot report its own absence. This decision makes staleness
  *checkable on demand*; it does not make it self-announcing. Anything stronger
  needs a second, independent scheduler — a separate card, not a hidden scope here.
- `.github/scripts/review_gate.py` is the gate engine (frozen path): this ADR is the
  pre-approval the frozen-path rule requires, and the merge still needs the Owner
  approval line naming the head sha.

## Risk and rollback

Risk: the freshness threshold is a new constant that can be wrong (too tight → red
on a healthy repo; too loose → silent for hours). It defaults to 45 minutes ≈ four
missed `*/10` ticks, and lives in one module constant plus an env override, so the
reviewer can argue with one number instead of a design.

Rollback: both changes are additive — revert the commit that adds the script, the
step and the formatter; the check a pull request receives is untouched either way,
and no state is written outside the check runs the gate already writes.

## Reconsider when

- The schedule is observed firing on time for two weeks, or GitHub documents a
  supported bypass for idle-repository throttling.
- A second consumer needs the freshness value as data rather than a command.
- Any proposal to change what `publish_check()` posts — that is a different ADR.

## Red half (today's tip must fail)

- `python3 -m unittest -v .github/scripts/test_review_gate_freshness.py` → file does
  not exist today (`MODULE_NOT_FOUND`); after: green, and one case fails on a
  stubbed 6h-old schedule with exit 1 and the `stale` line.
- `python3 -m unittest -v .github/scripts/test_review_gate.py` → today no case
  asserts the skip line contains `check id`; after: it does.
