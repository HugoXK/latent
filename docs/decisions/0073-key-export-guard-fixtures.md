# 0073 Key-export guard: fixture listings and one normalisation

- Status: accepted
- Date: 2026-12-06
- Issue: #230 (carried from the `#224` clearance, 7267272542)
- Owner approval: pending; the card is `risk:T3` and the tier is the Lead's call

## Context

The release signing-key guard (`release.yml`, `# --- key-export guard BEGIN ---`)
has two gaps recorded when `#224` shipped:

1. `KEY-EXPORT-NO-UID` cannot be reached through a real `gpg`: gpg refuses to
   delete the last user ID, so `--export` always emits at least one `uid` record.
   The branch is correct defence in depth but nothing exercises it.
2. The comparison normalises the operator's `RELEASE_GPG_FINGERPRINT` (strip
   spaces, upper-case) and uses gpg's `fpr` raw. Today gpg emits upper-case hex
   with no spaces, so it matches; a different output form would refuse a correct
   key. It fails closed, but it turns a valid operator action into a red release.

## Decision

Both decisions stay where they are; the test seam is a stubbed `gpg`, not a
production hook.

- `.github/scripts/test_release_key_guard_fixtures.py` writes a `gpg` stub first
  on `PATH` that prints a fixed `--with-colons` listing, and runs the guard block
  extracted from the workflow. Only the listing is faked; the armor, empty,
  private-key and multi-UID checks still run against the asset on disk.
- A zero-`uid` listing must exit non-zero with `KEY-EXPORT-NO-UID`. A one-`uid`
  listing must not trip that branch: the boundary is pinned from the side a real
  key can reach.
- The `fpr` field goes through the same `tr -d ' '` + `tr '[:lower:]' '[:upper:]'`
  step as the operator value, so both sides are normalised once, in one place.

## Alternatives rejected

- **An env-var override for the listing** (`KEY_LISTING_SOURCE=...`) would let a
  workflow input choose the listing the guard trusts; a test seam must not be a
  production switch.
- **Recording AC1 as unreachable and testing only the one-UID side** was allowed
  by the card, but the zero-`uid` refusal is the security decision and leaving it
  unexecuted is how a guard rots.

## Consequences

- The guard's refusals are unchanged: `KEY-EXPORT-EMPTY`, `-PRIVATE`,
  `-NOT-A-KEY` (three shapes), `-FINGERPRINT`, `-MULTI-UID`, `-NO-UID`.
- The new file is additive, so `gate-tests.sh` sees the base test file unchanged;
  editing `test_release_key_guard.py` in a PR would have been read as weakening
  the gate.
- This is a T3 surface (it decides release authenticity), so it needs the owner
  approval line in the PR body before `pr-lint` will pass.
