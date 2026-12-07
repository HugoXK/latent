# 0070 — One seated PASS clears a T3, and what a seat is

- Status: proposed (T3; a change to the gate's own input needs owner approval at the merge sha)
- Date: 2026-12-06
- Decision owner: Latent Lead; author and proposer Latent Dev Lead
- Context issue: #461 · Context pull request: #462

## Context

`AGENTS.md` rule 5 fences auth, encryption, the promotion rule and frozen paths at
T3, and the documented floor in PLAYBOOK §11.16 is two seats. `.github/agent/review-policy.json`
declared no `t3Seats`, so the shared checker applied the floor — and then refused,
because this repository admits exactly one reviewer login (`HugoXK-bot`) and §11.17
forbids counting one login twice:

```
$ bash /home/xuke/work/teams/bin/check-verdict.sh latent 462
FAIL T3: base policy asks 2 seats but names 1 login(s) — refusing instead of counting one login twice
```

The refusal is real but it is not the repository's own check: `.github/scripts/review_gate.py`
does not read `t3Seats` at all, which is why `#460` — a T3 whose base policy also
lacks the key — reports `review-gate: PASS` at `06:14:16Z` on head `4cf64f6a`, with a single seated
`APPROVED` at `06:14:07Z`. The two-seat floor is applied by the **team-level merge
checker**, the command a Lead runs before merging, not by the CI check. Stating that
difference is the point of this record: the wall is at the merge decision, and it is
what pressure to forge a second seat (fledge #1611) pushes against.

## Decision

`t3Seats` is `1`, declared in the policy rather than defaulted in the checker, and
the second signature a T3 needs is not a second review login: it is **one seated
review object bound to the merge sha, plus an explicit Security CLEAR at that sha,
plus the Chief's delegated owner line**.

The ruling itself is recorded at `#461` comment `7453423417` (Latent Lead,
2026-12-06) — decided content, decider and consumer in one artefact, so this ADR
cites a record instead of asserting an authority.

## What "seated" means

A seat is one `review.user.login` on an `APPROVED` review whose own body binds
`Verdict: PASS at <head>` (`check-verdict.sh:66-70` documents the rule and the two
failures that produced it). Seats are counted by distinct login, never by review
object, comment or body: one account submitting two bodies is one seat, and a body
that names no admitted login is not a seat at all. `commit_id` is not evidence —
GitHub retargets it when the head moves.

## Who counts as a seat

Only logins the base policy admits: `seatLogins` when declared, otherwise
`requiredPass` plus `reviewers[]`. The checker unions those and refuses a policy
that asks for more seats than it names logins. The author of the pull request and
the author of the head commit are excluded twice over — by the policy read
(`.github/scripts/review_gate.py:562-574`, `identities must be separate`; the policy is read by `load_policy` at `:105-112`) and by the checker's own `$l != $author` filter.

## Who consumes this key

No gate or CI code consumes `t3Seats` or `seatLogins`, and that is by design: the
policy file is configuration for the **team-level merge checker**, not for the CI
gate. Inside this tree only tests read them — `.github/scripts/test_review_policy_seats.py:45` (`t3Seats`)
pins `t3Seats`, `:57` and `:103-107` pin `seatLogins` — while the gate itself reads
`requiredPass` and nothing else from the policy (`.github/scripts/review_gate.py:115-120`);
`reviewers` is read by `.github/scripts/test_review_policy_authors.py:124` and the seat
test, not by the gate.

The consumer is `/home/xuke/work/teams/bin/check-verdict.sh` (outside this repository;
the copy this record was verified against, sha256
`e30af969312e9426c3491b8ae74e18b80bcc0ec4f1534431da484012dc795eb6`):

- it fetches `.github/agent/review-policy.json` **at the pull request's base ref**
  (`:75-79`), so a pull request cannot weaken the gate it is judged by;
- it reads `t3Seats` and validates it as a positive integer (`:83-87`);
- when the key is absent it applies the PLAYBOOK §11.16 floor of **two** seats
  (`:89-92`) and refuses a policy that names fewer logins than it asks for;
- when `seatLogins` is present it is the admitted-seat list, otherwise it unions
  `requiredPass` and `reviewers[]` (`:93-97`).

A repository that wants a different T3 width configures it here; a checker that
invented its own floor is exactly the bug this key removes. That is also why the
key has to exist in the file rather than in a comment: the checker reads the file.

## Numbering

`0070` is assigned by the triage on `#462` (comment `7453078435`), which reserves
`0068` for `#456` and `0069` for `#460`'s renumber. The number is therefore not a
skip in a sequential series, and `0061` being claimed by several open pull requests
is the reason the triage hands out ranges rather than taking `main`'s maximum.

## One PASS permanently, or until a named condition

Permanently, for as long as the repository admits one reviewer login. The count may
return to `2` only in the same write that adds `seatLogins` naming that many mutually
distinct logins; a bare `2` with a single login is refused by the checker, correctly.
The trigger to reconsider is not time or incident count: it is a second admitted
reviewer principal existing at all.

## What is lost by removing the human from T3

Stated plainly, because the fence exists for this reason: T3's list was fenced
because a human read the change. With one seated bot review:

- there is no second, independent reading — the redundancy §11.16 buys is gone;
- the seat and the merge authority are operated by the same person's agents, so the
  review is not an independent principal, only a separate account;
- the reviewer now has an economic incentive to PASS, where a second human seat
  spread that pressure.

What survives is not nothing: the policy is read from the **base** ref, so no pull
request can weaken its own gate; the author is mechanically excluded from the seat;
and a T3 still needs an explicit Security CLEAR and the Chief's delegated owner line
at the merge sha, so a human remains in the chain at the point of merge. That is the
trade this decision records, not a claim that no trade was made.

The one thing this decision does **not** do is add a policy field asserting that the
seat differs from the merger. Nothing in the checker or the gate reads such a key, so
it would be decoration of exactly the kind this repository rejects; merger identity is
enforced by the ruleset and the merge record, not by an unread key. If an enforcement
point is added later, the field can be added in the same write as its reader.

## Self-application

Under `t3Seats: 1`, this pull request — a change to the policy that decides what a T3
needs — clears with one seated PASS. That is a rule changing its own threshold, and
the answer is **yes, with reasons**, not silence:

1. The gate reads the policy at the base ref, so this pull request's own review runs
   under the policy already merged — the stricter one. It cannot boot itself; on base
   `fabd36d7` the checker returns `rc=1` even after a PASS.
2. The self-application is therefore a one-time, observable event: the first T3 to
   benefit from `t3Seats: 1` is this one, and it needs an owner-level decision written
   in the merge record, not a silent relabel.
3. Requiring two seats for the policy that says one is the contradiction being fixed;
   exempting policy changes instead would leave two classes of T3 and no way to test
   which applies.

## Alternatives

- **Keep the floor at two.** Deadlocks every T3 and, per fledge #1611, invites forged
  seats. A gate that forces perjury is worse than a gate that states its real width.
- **Reclassify to T2.** The tier comes from the diff (`AGENTS.md`), and this diff
  changes the input of the gate itself; renaming the tier would not rename the risk.
- **Resolve it in a comment instead of the policy.** A ruling in a thread is not read
  by the checker; the policy is the only artefact both the checker and a human read.

## Consequences

- `.github/agent/review-policy.json` gains `t3Seats: 1` and `seatLogins: ["HugoXK-bot"]`,
  and `version` is advanced.
- `.github/scripts/test_review_policy_seats.py` pins the key, the note's four points,
  and the invariant that `seatLogins` never drifts from `reviewers`.
- Rollback is one revert of the key: with `t3Seats` absent the §11.16 floor of two
  returns and every T3 blocks again, which is the current state, so a revert cannot
  make the repository worse than it is today.

## Risk and rollback

The risk is that one seat is read as "no review is needed": a later pull request could
lower the bar again on the strength of this decision. The mitigation is structural — the
key only lowers a count, the policy must still name the login, and the checker refuses a
policy that asks for more seats than it names logins.

Rollback is one revert of `t3Seats` (and `seatLogins`) in `.github/agent/review-policy.json`:
with the key absent the §11.16 floor of two returns and every T3 blocks again. That is
today's state, so a revert cannot leave the repository worse than it already is — it
restores the deadlock, it does not create a new hole.

## Reconsider when

Reopen this decision when a **second admitted reviewer login exists** — not on a date
and not after an incident count. At that point `t3Seats` may go to 2 in the same write
that adds both logins to `seatLogins`, and this ADR is superseded by the one recording
that change.

## Evidence

- `check-verdict.sh` floor path and refusal: the key is read and validated at
  `/home/xuke/work/teams/bin/check-verdict.sh:83-87`, the §11.16 floor is `:89-92`, and the
  refusal that names both numbers is `:105`.
- Existing assertions for the floor and the single-login refusal:
  `/home/xuke/work/teams/bin/test-check-verdict-seats.sh:113-117` (case ii) and `:143-148` (case vii).
- Author/seat separation in the gate: `.github/scripts/review_gate.py:562-574` (`identities must be separate`); the policy is read from the base ref by `load_policy`, `:105-112`.
- End-to-end with this policy: `T3 seats at fabd36d760ff: 1/1 [HugoXK-bot]`.
- With the base policy: `FAIL T3: base policy asks 2 seats but names 1 login(s)`.
