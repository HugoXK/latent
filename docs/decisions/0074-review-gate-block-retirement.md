# 0074 — A block at the head is retired by two records, not by a later PASS

- Status: accepted
- Date: 2026-12-06
- Decision owner: Latent Lead (ruling on #278, 2026-12-01), implemented by
  Latent Dev 2
- Context issues: #274 (the merge that exposed it), #278 (the rule), #469 (the
  same contradiction in `CONTRIBUTING.md`, fixed in PR #472)
- Frozen path: the gate engine, `.github/scripts/review_gate.py` — T3, owner
  approval before merge

## Context

`#274` merged at `00:25:36Z` on a head SHA that carried both an unresolved
`CHANGES_REQUESTED` (review `6122959836`, 00:23:14Z) and a later `APPROVED`
(`6122964540`, 00:23:49Z). `docs/review.md` said two things that disagree in this
direction: "a `REQUEST_CHANGES` at the same SHA blocks" and "the newest verdict
wins". `newest_verdict` implemented the second: it collected every verdict at the
head, sorted by timestamp and took the last one. The block was retired by nothing
but the clock, and no artifact recorded that a block had existed.

GitHub's own review state has the same last-wins shape, so the gate and the API
agreed, which is why nothing flagged it.

## Decision

A `CHANGES_REQUESTED` review by the required reviewer at the head SHA is a
**block**. It is retired only by two records, both at that head:

1. **The reviewer's record** — a line of its own in the newest PASS body:
   `Supersedes: <review-id>`, one line per block. The id must resolve, through
   `GET /pulls/{n}/reviews`, to a review by `requiredPass` with
   `commit_id == head` and `state == CHANGES_REQUESTED`. An id that resolves to
   nothing, to another login, or to an `APPROVED` review retires nothing.
2. **The human's record** — an issue comment by a login in `writers` other than
   `requiredPass`, containing a line of its own:
   `Dismiss: <review-id> at <40-hex sha>`, with the sha equal to the head.

Until both exist, the gate returns `False` with a summary that starts with
`mixed state` and names the review ids still open. A later PASS alone never
retires a block.

Both grammars are whole-line, and they are read through the same container rules
as `Verdict:`: a copy inside a fence, a blockquote, or four spaces past its
container is quoted content, not a record.

## What this does not do

**Per-seat attribution is out of scope.** Every review seat posts as the single
login `HugoXK-bot` (`.github/agent/review-policy.json`), so no script can tell
which seat wrote a review. This record makes retirement explicit and attributable
to a named review object and a named human; it does not invent seat identity.

**The id is not a credential on its own.** It is resolved against the live review
list on every run, with the reviewer login, the head and the state checked. A
free-standing string in a body buys nothing.

**A `REQUEST_CHANGES` verdict posted as a comment is not a retireable block.** It
has no review object for `Supersedes:` to name, and the pinned grammar has no id
for it, so this record does not make it one: it blocks while it is the newest
verdict, and a later PASS still retires it. Closing that needs an id for comment
verdicts first; it is filed as `#479`.

## Rejected alternatives

- **Last-wins with a warning.** The failure mode is silent: the merge happens and
  the warning is read afterwards, if at all. #274 is the evidence.
- **Reorder only (make an earlier PASS lose to a later block).** That fixes the
  direction `#274` did not take, and leaves the actual case — a later approval
  erasing an earlier block — unchanged.
- **Block all merges once any `CHANGES_REQUESTED` exists on the PR.** A block at an
  old commit is already void with that head; blocking on it would make a second
  push impossible without the reviewer rewriting history.
- **A new persistent identifier for the approval (the `approval_id` class in
  #166).** It needs a schema and a migration for a value the review list already
  carries, and #166 owns that id for gate decisions, not for this one.
- **GitHub's review dismissal API.** The gate is read-only with respect to the
  pull request and does not dismiss reviews; the human record is a comment so the
  audit trail stays in the timeline.

## Migration and compatibility

No data migration: the rule reads artifacts that already exist on every pull
request. Existing PASSes keep their meaning while no unresolved block sits at the
same head. A PR that has a block and wants to merge now needs one `Supersedes:`
line in the next PASS and one `Dismiss:` comment from a writer; the reviewer's
message on a blocked PR names both, so the author is told what to ask for.

## Evidence

- `#274` reviews `6122959836` (`CHANGES_REQUESTED`, 00:23:14Z) and `6122964540`
  (`APPROVED`, 00:23:49Z), both `commit_id = 5910e040…`; merged 00:25:36Z.
- `.github/scripts/review_gate.py` — `newest_verdict` sorted and took the last
  verdict before this record.
- `docs/review.md:69-73` (`retired by two`) — the rule that replaced the two contradictory sentences.
- `#278` — the thirteen cases in `.github/scripts/test_review_gate_supersede.py`;
  the red half is in the pull request body.
