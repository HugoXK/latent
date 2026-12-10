# 0101 — `verify_posted()` retries the readback, bounded, keyed on the write's id over all runs

- **Status:** proposed (lands with the change it describes)
- **Date:** 2026-12-10
- **Decision owner:** Latent Dev, reviewed by `HugoXK-bot`
- **Context:** #631 (from `#616`, `#607`)

## Context

`review_gate.py` writes the required `review-gate` check itself, then calls
`verify_posted()` to prove the head carries what it wrote (`#215`). That function
read `/check-runs?filter=latest` once and compared conclusions.

On `#616` the write and the read happened in the same second: the check
`148376076134` was created `completed/success` at `2026-12-09T14:30:05Z`, and the
readback returned `148255936291`, the `11:20:26Z` failure. The job ran
`::error title=review-gate::no check posted for 55c5d88… (expected success, found
failure)` and exited 1, while the head's required context was green. The gate
reported "not posted" for a check that was posted.

`filter=latest` is eventually consistent: a row can be visible to the write
response before it is the newest row the list endpoint returns.

## Decision

`verify_posted()` keeps re-reading until the row it wrote is visible, or a budget
runs out:

- the readback is accepted when a run has the conclusion this dispatch decided
  **and** an id belonging to this write — the id from the write response, or the
  id of the run a PATCH updated;
- the common case reads `filter=latest`; when the newest row is not this write,
  the read falls back to `filter=all`, because `review-gate.yml` can run a cron
  pass beside a per-PR pass, and the newest `success` for a head may belong to
  the other dispatch. The id, not the conclusion, is what names this dispatch's
  row, and only the full list can show it (`#643` review);
- the budget is `VERIFY_READBACK_ATTEMPTS` × `VERIFY_READBACK_INTERVAL_SECONDS`
  (10 × 3s = 30s), a module constant, well inside `review-gate.yml`'s
  `timeout-minutes: 5`; no unbounded wait and no second write;
- exhaustion still fails closed with `sys.exit(1)` and the same
  `::error title=review-gate::` shape, now naming the expected id, the ids and
  conclusions actually read (first three), and the attempt count.

The waiting is `time.sleep`, so the tests patch `review_gate.time` and never
sleep. `readback_conflict()`, `CANCELLED_SUITES`, `publish_check()`'s early return
and the POST conclusion text are untouched: this changes *when a read is
believed*, not what a run is published as.

## Consequences

- A dispatch that posts and is read back too early no longer turns its own job
  red; the window is 30s, so a genuinely dropped write still fails.
- The worst-case dispatch takes 30s longer before it reports a lost write.
- A defect of the same shape as `#616` — the head is green, the job is red — no
  longer needs a human to re-run it.
- Two dispatches for one head no longer make the older one red: both find their
  own id in the all-runs list. `.github/workflows/review-gate.yml:33-35` (`run_id`) gives a `schedule` run its
  own concurrency group (it has no pull-request number), so overlap is expected,
  not exceptional; this change makes it safe instead of changing the schedule.
- This does not make a red `review-gate-runner` job line green retroactively; the
  line belongs to that run, not to the next one. `check-verdict.sh` counting that
  job line is `#590` AC1 and is out of scope here.

## Tier

T2 (`risk:T2` in the PR body and the label): the diff changes the path that
verifies the required `review-gate` check before a job reports success, so it
carries the ADR obligation. It is **not** a frozen path (ledger, verifier, gate
engine in `packages/core`, promotion rule), so owner approval beyond the ADR
review is not required. The gate's decision is untouched: `readback_conflict()`,
`CANCELLED_SUITES`, the POST conclusion and the verdict path are byte-identical;
only when a written check is *believed* changes.

## Verification

Red first, at the previous head `64a7209c` (the tests are new; the tree is the
predicate this ADR replaces):

- `test_a_concurrent_dispatch_newer_than_this_one_does_not_fail_the_older` exits
  1 after 10 reads, because `filter=latest` can only return the other dispatch's
  id — the false red this ADR removes;
- the same case passes at this head: 7 tests / 7 OK.

Mutation, the coverage `#643`'s review found missing:

- deleting `and (not expected or posted.get("id") in expected)` from the
  predicate makes `test_a_stale_success_with_a_foreign_id_still_fails_closed`
  fail; before this change the same deletion left the whole suite green.

`Ran:` `cd .github/scripts && python3 -m unittest -v test_review_gate_verify_posted`
→ 7 tests / 7 OK at this head. `Not run:` no live two-dispatch race against the
GitHub API; the two dispatches are modelled by patched `latest_check` /
`posted_checks` rows.
