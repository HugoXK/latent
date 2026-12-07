# 0026 — `authors` means commit authors; `Written-by:` is not validated here

- Status: accepted (T2; review at the tip is the gate)
- Date: 2026-11-30
- Decision owner: Latent Lead (HugoXK), on the #232 triage ruling
- Context issue: #232

## Context

`.github/agent/review-policy.json` gained an `authors` key in #228 (merged
`24e97a76`, blob `0b97fb87`): eight `<seat>@latent.invalid` addresses, each the
measured `git config user.email` of one seat worktree. In this team the same
word names a different thing — the `Written-by:` whitelist of PB 7.3 — and a
consumer for that reading already exists outside this repository: `fledge`
`scripts/lib/pr-body.mjs` (`attributionList()`) lowercases the policy's
`authors` array, and `:104-107` (`checkAttribution()`) fails a pull request whose
`Written-by:` value is not in that list.

The two meanings cannot both hold. Measured at `139ac877`
(`139ac8770e30b663213cb498b32194239c60faa3`, 2026-11-30T16:11Z), and dated to
that instant because the population moves with every merge: 87 merged pull
requests carried 48 `Written-by:` occurrences in 8 distinct spellings.

- The values are mostly seat text, but not only seat text — the 48 occurrences
  break down as `Latent Dev 1` (19), `Latent Dev 3` (12),
  `Latent Dev 2 (Developer)` (7), `Latent Dev 2` (4),
  `Latent Dev 1 <dev-1@latent.invalid>` (2), `Latent Lead` (2),
  `Latent Dev 2 (HugoXK)` (1), `Latent Test` (1). Two occurrences are an
  address — `#256` (08:49:36Z) and `#264` (10:50:45Z) — so "every value is seat
  text, never an address" would be false, and a name list is no better: the
  field is free text, one seat family already carries three spellings
  (`Latent Dev 2`, `Latent Dev 2 (Developer)`, and `Latent Dev 2 (HugoXK)` from
  `#261`), so no name list is reliable.
- The commit authors are not in the list either: the GitHub commits API for
  `main` reports 8/8 commits authored by
  `Day Dreamer <87640074+HugoXK@users.noreply.github.com>`, an address absent
  from `authors`. (`git log --format='%an <%ae>' -8 main | sort | uniq -c` in the
  local verification clone returned one row, because that clone is shallow; the
  API query is the measurement that covers all eight.)

Porting the consumer unmodified would therefore turn every latent pull request
red (`Written-by "Latent Test" is not in the authors list`) and would also fail
on latent's own history — the same failure class as the frozen release train in
#1358. Doing nothing leaves the collision for the next lane that ports code from
`fledge`, which is how #228 landed it.

## Decision

1. **In latent, `authors` has exactly one meaning: the commit-author address
   list.** Its eight values are unchanged; no seat name, no wildcard and no
   owner address is added.
2. **`Written-by:` is free-form seat attribution in a pull request body and is
   not validated against `authors` here.** Latent installs no consumer that
   reads it that way, and a future port must adapt the consumer instead of
   widening the key.
3. **The ruling is written into the file and pinned by a test.** The policy
   `note` states both halves, and `.github/scripts/test_written_by_contract.py`
   (new file; no base gate test is touched) asserts: the note carries the
   commit-author statement and the `Written-by:` exemption; every `authors`
   entry is still a plain `<seat>@latent.invalid` address and the list is
   exactly the eight seats; the five measured `Written-by:` values, run through
   a verbatim port of `attributionList()`/`checkAttribution()`, classify as not
   admitted and contain no `@` — by design, not by accident; and each of the
   eight seat addresses stays admitted under the commit-author meaning.
4. **No policy value changes, no consumer is ported, no existing gate test is
   edited.**

`.github/scripts/pr_lint.py:27` has a `SKIP_AUTHORS` constant that is the pull-request *login*
of the skip list — the same word, a third different thing. It is deliberately
untouched: it never validated `Written-by:`.

## Alternatives

- **Option A — carry both domains** (add `Latent Dev 1`… seat names beside the
  addresses and relax the domain assertion): not implementable against the
  repository's own anti-weakening rule. `.github/scripts/test_review_policy_authors.py:89-93` (`test_list_is_exactly_the_latent_seats`)
  asserts the list equals exactly the eight seat addresses, and
  `test-integrity.sh:20-25` fails a card whose pull request modifies any base
  `test_*.py`. Option A would need a second ADR that changes the anti-weakening
  rule, which is out of scope for this card.
- **Add `HugoXK`'s noreply address to `authors`**: blocked by the same exactness
  assertion, and wrong on the merits — the commit-author list is the seat
  worktrees' identity, while repository merge authority is the owner's login,
  not a seat.
- **List the five `Written-by:` spellings in `authors`**: measured to be
  brittle (the field is free text, and a decorated spelling already exists), and
  it would make one key mean two things at once — the defect, not the fix.
- **Do nothing**: leaves the collision unstated for the next port.

## Consequences

- A future `Written-by:` consumer must be adapted at the port: at latent the
  value is not checked against `authors`, and if a check is ever wanted it needs
  its own explicit key and its own ADR.
- A pull request that moves a seat name or the owner's noreply address into
  `authors` now fails the new test as well as the existing one.
- Nothing changes at runtime: `review_gate.py` does not read `note`, and every
  other key in the policy file is byte-identical to the base.
- No retro-attribution of #228 or any merged pull request; #228 is not reopened.

## Tier

T2, as declared on #232 (`risk:T2`; acceptance criterion 5 requires exactly one
`- [x] T2`) — the ADR is the T2 obligation. The diff is one `note` string, one
new test file and this document. It is not a frozen path: no ledger, verifier,
gate engine (`packages/core`) or promotion rule is touched, and
`review_gate.py` is byte-identical to the base, so owner approval beyond the ADR
review is not required (the same analysis 0025 used).

## Risk and rollback

- The note is prose; the test pins the two required phrases, not the full
  argument, so a careless edit that keeps both phrases could still contradict
  them. That is caught by review, not by CI.
- A later lane may read `authors` without reading the note; the test's verbatim
  port exists so the failure is visible in CI before such a consumer ships.
- Rollback is a single revert: no migration, no stored data, no runtime state.
  The file is read on every gate run, and the test is additive.

## Reconsider when

- latent installs a consumer that must validate `Written-by:` — then define a
  separate explicit key (for example `attribution`) in its own ADR;
- the team rule changes `Written-by:` from free-form seat names to addresses;
- latent introduces a commit-authorship check of its own — the owner's noreply
  address then needs a separate ruling, not an addition to `authors`.
