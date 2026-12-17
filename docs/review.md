# Review gate

- Status: active
- Date: 2026-11-25
- Owner: HugoXK

`main` is protected. A pull request merges only when the required checks pass and
**`HugoXK-bot` posted a PASS at the head SHA**. This page explains what counts, how
the gate runs, and how to get a PASS.

## Why a separate reviewer

Latent is an idea-development product; the author is the person most likely to
believe their own reconstruction. The reviewer identity is separate from the
author identity:

- author: `HugoXK` (and the `Day Dreamer` profile);
- reviewer: `HugoXK-bot`.

The author of the tip may never PASS it. That rule is checked, not assumed.

## What counts as a PASS

The gate reads four channels and takes the **newest verdict at the head SHA**:

1. **PR review** — a review by `HugoXK-bot` with `state: APPROVED` whose body
   names the head it read: `Verdict: PASS at <sha>` or `## Review — PASS at <sha>`
   (7–40 hex, prefix of the head). The review object's `commit_id` is not used:
   GitHub moves it to the new head when the branch moves, so a review can appear
   to cover a tree its body never named (#429).
2. **PR review body** — a `COMMENTED` review whose PASS line names the head SHA
   (a bare `Verdict: PASS` is bound by a prose head reference instead), under the
   same parser as the other channels (below).
3. **PR issue comment** — a comment by `HugoXK-bot` that contains the head SHA and
   `Verdict: PASS`.
4. **Commit comment** — a comment by `HugoXK-bot` on the head commit whose body
   contains `Verdict: PASS`. `HugoXK-bot` has used this channel too and it stays
   accepted; a commit comment does not trigger a workflow, which is why the gate
   also runs on a schedule.

Channels 3 and 4 accept a PASS only. A `Verdict: REQUEST_CHANGES` there is not a
verdict and is not counted: a comment has no review object and no id for the
`Supersedes:`/`Dismiss:` rule, so a block is a `CHANGES_REQUESTED` review only
(#479). A reviewer who wants to block submits a review.

### Channel 2 and `approval_sha`

Channel 2 and the `APPROVED` body sha use one parser, not two. A verdict is read
only from an unquoted, unfenced line that starts with `Verdict:` or
`## Review —`; a line GitHub renders as code or a blockquote is quoted content and
scores nothing. The head reference is read the same way: the head, or its
seven-character prefix, must sit on a prose line, so a sha inside a fence, a
blockquote or an inline code span does not bind a prose verdict. A withdrawal
before the line makes the body score nothing.

- **Channel 2 (`COMMENTED`)** must name the head, like a PR issue comment. When
  its PASS line carries a sha, that sha must be the head: a head mentioned
  elsewhere in prose does not rescue `Verdict: PASS at <stale>`. A bare
  `Verdict: PASS` with no sha still needs a prose head reference, and one naming
  an older tree is not a PASS here.
- **`approval_sha`** is not extracted by a whole-body regex. It reads the sha from
  the first prose PASS line that carries one, so `Verdict: PASS at <head>` inside
  a fence cannot reach channel 1.

These rules are pinned by
`.github/scripts/test_review_gate_head_binding.py`; each refused case passed the
gate before the rule existed (`#481`).

A `REQUEST_CHANGES` **review** at a head SHA blocks until it is retired by two
records, both at that head: the newest PASS names that review object
(`Supersedes: <review-id>`, one line per block) **and** a human who is not the
reviewer records the dismissal in an issue comment (`Dismiss: <review-id> at
<40-hex sha>`, the sha equal to the head). A later PASS alone never retires a
block: the gate fails closed and its summary starts with `mixed state`, naming the
ids still open (#274, #278). The id has to resolve to a `CHANGES_REQUESTED` review
by `HugoXK-bot` at this head — a missing id, another login's review, or an approval
retires nothing — and the dismissal has to come from a login in `writers` other
than `requiredPass` in `.github/agent/review-policy.json`. Both markers are whole
lines; a copy inside a fence, a blockquote or an indented code block is not a
record.

A new commit moves the head, so every PASS is tied to a tip: **a new commit voids
the PASS**, and a block recorded at the old head is void with it.

A docs-only pull request is not special. The auto-pass was withdrawn
(`docs/decisions/0010-docs-only-auto-pass-withdrawn.md`), and
`test_docs_only_without_verdict_blocks` in `.github/scripts/test_review_gate.py`
pins it: a diff that touches only `.md` files with no verdict at the head is
blocked like any other.

The gate also requires that the PR author is not `HugoXK-bot`. A reviewer cannot
approve its own tip.

### Only a live object at the head counts

A dismissal kills the review object, and the gate believes the event over the
list: GitHub can still answer `state: APPROVED` for an object it killed seconds
earlier, so the id in the `review_dismissed` payload is subtracted before any
verdict is scored (`#499`). An `APPROVED` object the list reports as `DISMISSED`
does not pass either. The same run rewrites the head's `review-gate` row, because
the row is rewritten when the set of objects scored changes, not only when the
conclusion does. A green `review-gate` row, a status row or the merge button is
not verdict evidence: green means the gate last read a verdict, never that a live
one exists now.

### What makes that PASS checkable

A verdict is a claim, so the gate reads the body behind it — the same rule the
lead applies by hand, now at the tip and in CI (`#386`). A PASS that fails any of
these is not a PASS, and the check summary names the missing piece:

| Rule | Why |
|---|---|
| a `Diff review:` marker — bare or as a heading, with the references on it or under it — opening a section that runs to the next heading | a verdict with no diff review has not read the diff |
| at least two distinct `file:line` references under it | one line is an impression; two are a reading. The same reference twice counts once. |
| a backticked command on a `Ran:` line at column 0 | `Ran: tests pass` is not evidence; the command is, and an indented `Ran:` is inside a quote |
| `Addressed:` when a `CHANGES_REQUESTED` came before this PASS, bare or as a heading | otherwise the review answers nothing |
| one `Supersedes: <review-id>` line per unresolved `CHANGES_REQUESTED` at this head, plus a `Dismiss: <review-id> at <sha>` comment from a writer | a later PASS alone would retire a block with no record that it existed (#274) |
| a `## Split` heading when the diff exceeds 800 lines (`pnpm-lock.yaml` excluded, since a lockfile is regenerated rather than read) | the size rule is not enforced by asking the reviewer to be careful |

`#375` is the case that produced this: it merged on an 820-character `APPROVED`
review with no `Diff review:` line, no command and no answer to the earlier
`CHANGES_REQUESTED`, at 1330 lines. The gate had asked only "is there a PASS at
the tip?" and answered correctly; the question was incomplete.

The rule is forward-looking, and a merged verdict from before it does not satisfy
it. Replaying the 20 merges that landed between `#377` and `#405` (`14:06Z`–`21:50Z`
on 2026-12-04) through `verdict_quality_problems` flags 8 (`#369`, `#375`, `#377`,
`#379`, `#380`, `#381`, `#385`, `#387`) and clears 12 — including both marker forms
the same reviewer writes today (`Diff review:` with the references on the marker
line, and the bare marker with the bullets under it). A PASS written from now on is
expected to clear it; the eight are history, not a backlog to rewrite.

## Required checks

| Context | Workflow | What it proves |
|---|---|---|
| `ci-ok` | `ci.yml` | `spec` + `node` passed at the tip |
| `pr-lint` | `pr-lint.yml` | linked issue, one risk tier, evidence block, changelog obligation |
| `review-gate` | `review-gate.yml` | the reviewer PASS at the tip |

`codeql`, `dependency-review` and `secret-scan` run as advisory checks. They are
visible in the PR, but they do not decide the merge today.

## How the gate runs

`review-gate.yml` triggers on:

- pull request open / synchronize / reopen / ready for review;
- pull request review submitted / edited / dismissed;
- issue comment created / edited;
- every 10 minutes (a scheduled repaint for commit comments);
- manual dispatch.

The job's own name is `review-gate-runner`; the script creates the required
`review-gate` check run on the pull request head. It creates a new run only when
the conclusion changed, so the schedule does not spam check runs.

The script checks out the **base** ref, reads the reviewer from
`.github/agent/review-policy.json` on the base, and executes no pull request code.

## Getting a PASS

1. Open the PR with the template filled in (`Fixes #N`, `Part of #N`, `Refs #N`,
   a `Bundle: #N, #N` line of two to four cards, or `No-issue:`; one risk
   tier, `Ran:` and `Not run:`).
2. Wait for `ci-ok` and `pr-lint`.
3. Let `HugoXK-bot` review the head. If it comments on the commit, the scheduled
   run picks it up within 10 minutes. You can also run it now:

   ```sh
   gh workflow run review-gate.yml -f pr=<number>
   ```

4. When the verdict is PASS, the `review-gate` check turns green and the PR can
   merge.

If the latest verdict is `REQUEST_CHANGES`, fix the tip. The next commit requires a
new PASS.

Merge with the head pinned, so a push that lands between the check and the merge
fails the merge instead of merging an unverdicted tip:

```sh
gh pr merge <number> --squash --match-head-commit <head>
```

## A red leg from queue starvation is not a verdict

`ci-ok` turns red when a required leg does not succeed, and a leg that **never got
a runner** does not succeed. Before reading a red `ci-ok` as evidence about the
code, read the leg's own timestamps:

```sh
gh api "repos/HugoXK/latent/actions/runs/<run>/attempts/<n>/jobs?per_page=100" \
  --jq '.jobs[] | [.name,.status,(.conclusion//"-"),.created_at,(.started_at//"-"),
        (.completed_at//"-"),(.runner_name//"-"),(.labels|join(","))] | @tsv'
```

An empty `runner_name` with a `created_at`→`completed_at` gap in the tens of
minutes means the job was queued and then cancelled, not run and failed.
`started_at` alone proves nothing: GitHub writes it for a job that is still
queued (#636).

Two rules follow. The starvation shape is `#610` at `1b89be60`, which carries the
cancelled `node-macos` leg quoted above; rule 2's superseded shape is `#615` at
`7396f2f7`, where the three cancelled runs are `review-gate` /
`review-gate-runner`, not a required leg that never got a runner.

1. **At most one manual re-run per head.** A re-run of a queued-then-cancelled leg
   is a queue lottery, not a fix. If the leg is cancelled again for the same
   reason, the answer is a new head or an explicit note — never a loop of
   `gh run rerun --failed`. Old runs are evidence; they are not re-run to "make
   them green".
2. **A cancelled leg may belong to a superseded run.** Both workflows cancel the
   older run when a newer one starts, under different keys: `.github/workflows/ci.yml` groups on
   `ci-${{ github.ref }}` (the branch), while `.github/workflows/pr-lint.yml` groups on
   `pr-lint-${{ github.event.pull_request.number }}` (the PR). A newer run then
   cancels the older one — the mechanism working, not a defect. Before re-running,
   check `gh api "repos/HugoXK/latent/actions/runs?head_sha=<sha>"`: a sha-scoped
   query covers both keys, and if a newer run already exists on that head, wait
   for it and re-run nothing.

## The merged tip is frozen

A merge is a squash commit on `main`, and that commit is never rewritten: the
protection refuses force pushes (per `.github/agent/required-checks.md`), so the
merged tip is the record. It cannot be re-reviewed, re-verdicted or corrected in
place.

1. **A verdict that arrives after the merge is void.** The gate binds a verdict to
   a head SHA. Once that SHA is merged the verdict authorises nothing, and it is
   not evidence for the next pull request either.
2. **A merged test is not corrected in place, and not without a registered
   correction.** `test-integrity.sh` compares a test with the version that merged,
   so editing the merged file is refused by default. The one way through is a
   registration that ships in the same pull request as the corrected test: a line
   in `.github/agent/test-corrections.txt` at the head, in the form
   `<test path> <adr path> <issue number>`. The gate-tests job runs the head's copy
   of the script, so the file it reads is the head's; a registration added to
   `main` afterwards is not visible to the pull request that needed it. The ADR
   named in the line must exist at the head, cite `#<issue number>`, and name the
   test's basename. `#252` was a correction that was not registered, which is why
   the guard refused it; it is not evidence that no correction channel exists.
3. **A correction is a new pull request with its own head and its own PASS.** A
   follow-up commit is not a channel: the same `ci-ok`, `pr-lint` and
   `review-gate` apply to it.

## Operational evidence: one real merge, end to end

[#316](https://github.com/HugoXK/latent/pull/316) is the worked example
(2026-12-02). It exercised every required check and the binding rule:

| What | Where |
|---|---|
| head | `842b4e599b4f2180df6236a695eaa1f6e3f27b94` |
| verdict | PR review `APPROVED` by `HugoXK-bot` whose body names the head (`Verdict: PASS at 842b4e5…`), review `6149241756` (channel 1) |
| `ci-ok` | [run 46862949221](https://github.com/HugoXK/latent/actions/runs/46862949221/job/143397600200) |
| `pr-lint` | [run 46863115154](https://github.com/HugoXK/latent/actions/runs/46863115154/job/143397316899) |
| `review-gate` | [run 143401196492](https://github.com/HugoXK/latent/runs/143401196492) |
| merge | squash `b480f8ed3263af15dea1ea9d27d3195daf9103a0` at 10:45:33Z |

The verdict arrived on **channel 1**, a submitted `APPROVED` review, as
`.github/agent/review-policy.json` describes; the commit comment (channel 4) is
still accepted and still relies on the 10-minute schedule, because a commit
comment does not trigger a workflow. Every channel binds to the head SHA and the
newest verdict at that SHA wins.

## The reviewer account

Review access is granted by the owner; an operator must not accept a write
invitation on the reviewer's behalf. The collaborator write invitation
`346189841` stays withdrawn — accepting it is an owner-only permission change
(`#9`) — and `HugoXK-bot` does not need it to post a verdict: a PR issue comment
(channel 3) works without collaborator write access. Without write access the bot
can still comment on commits on a public repository, but it cannot submit a PR
review (channel 1). The write permission `HugoXK-bot` holds today and the
invitation `346189841` are two separate things: the invitation stays withdrawn,
while the account's current permission on the repository is `write`, which is what
makes channel 1 possible.

The bot submits a **PR review** whose body names the head it read — `APPROVED`
with `Verdict: PASS at <sha>` (channel 1) — and has also posted commit comments
(channel 4). Both remain valid, and a commit comment is enough without a
submitted review: the gate does not require the review, only a verdict bound to
the head. Do not read `commit_id` to decide what a review covers. GitHub moves it
to the new head when the branch moves, so only the body says which tree the
reviewer read — see [What counts as a PASS](#what-counts-as-a-pass) (#429).

## Fork pull requests

The default `GITHUB_TOKEN` is read-only for a pull request from a fork, so the
script cannot create the `review-gate` check. Use a same-repository branch for
now. A maintainer can run the gate manually from a trusted branch if a fork PR
must be evaluated; do not switch to `pull_request_target` just to obtain write
access.

## Emergency

The owner can temporarily remove protection:

```sh
gh api -X DELETE repos/HugoXK/latent/branches/main/protection
# do the emergency work
# re-apply the protection from .github/agent/required-checks.md
```

Record the reason in the PR. A bypass is not a PASS.
