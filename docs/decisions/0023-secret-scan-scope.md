# 0023 — Secret scanning covers live branches and tags, not closed-PR heads

- Status: accepted
- Date: 2026-11-29
- Owner: HugoXK
- Issue: #100

## Context

`#98` added a rule-scoped, path-scoped allowlist to `.gitleaks.toml`
(`targetRules = ["generic-api-key"]`, path `data/model-replay/[0-9a-f]{64}\.json`)
because a deleted synthetic replay fixture at `868fbc399a0b` was still reachable
through a fetched branch. Its removal condition — "unreachable" — could never be
met: the branch is gone, but GitHub keeps `refs/pull/63/head`, `refs/pull/64/head`
and `refs/pull/97/head` for closed pull requests, and all three contain the blob.
An all-refs reachability test therefore stays non-zero for reasons no branch
deletion can change.

## Decision

1. The acceptance is narrowed, verbatim: **"unreachable from any live branch or
   tag — the history CI and the release pipeline scan"**. That is the property the
   gate actually enforces; closed-PR heads are immutable server-side refs, not
   code any pipeline builds.
2. `.gitleaks.toml` contains only `[extend] useDefault = true`. No allowlist, and
   none may be re-added or widened for this path.
3. The scan stays `gitleaks git . --config .gitleaks.toml --redact --exit-code 1`
   — history mode; no `--no-git` or directory-mode swap to dodge the residual.
4. `.github/scripts/secret-scan-selftest.sh` is the anti-regression: after the
   removal it requires three planted credentials **and** a generic key on the old
   replay-fixture path to be found, so an exemption for that path fails the build.
5. **No frozen path is touched** — the Tier section below states why the T3
   approval comes from the surface ruling and not from a frozen path.

## Owner approval

- **Merged sha:** `094ceda1df16c6ce916c3a9a60b3e92d543bd750` — the `#145` squash
  into `216fd3a7e` at 2026-11-29T07:44:17Z.
- **Record:** #211 comment `7409914499` at 2026-12-04T11:16Z — the Owner chose
  **ratify** over revert; the merged tree stands unchanged.
- **Scope:** the approval covers the seven-file diff of `#145` only
  (`.gitleaks.toml`, `.github/scripts/secret-scan-selftest.sh`,
  `.github/workflows/security.yml`, `SECURITY.md`, `docs/security.md`, this ADR,
  `changelog.d/100.security.md`). It is not a precedent for any other T3 merge: a
  T3 change still needs its own approval line before it merges.

The merge itself carried no owner approval line: the surface was ruled T3 by
Chief in #100 comment `7251672880` (2026-11-29T06:08:30Z); the narrowed
acceptance was approved in #100 comment `7251548665` (2026-11-29T05:56:22Z,
adopting Security's position in `7251544242`, 05:55:55Z); and #100 comment
`7251777120` (06:18:40Z — no merge, no signature) parked the merge on that
tier's approval step, which had not happened when the merge landed at 07:44:17Z.
#211 carried that deviation; the ruling above repairs the record, and the change
strictly tightens detection — the exemption is removed and the selftest now
fails if one is re-added — which is why Security accepted it.

## Residual

- **Snapshot and method** (reproducible): measured **2026-11-29T06:37Z** on a clone
  of `main@7e4685ae1`. Fetch the four PR heads one at a time —
  `git fetch origin '+refs/pull/63/head:refs/remotes/pr/63'` (same for 64, 97,
  145). Then:
  `git for-each-ref --contains 868fbc399a0b --format='%(refname)' refs/remotes/origin/`
  → **empty** (33 remote heads); the same over `refs/remotes/pr/` → exactly
  `refs/remotes/pr/63`, `pr/64`, `pr/97`; `git tag --contains 868fbc399a0b` →
  **empty** (1 tag, `v0.2.0-alpha.1`); and
  `gh api repos/HugoXK/latent/commits/868fbc399a0b/branches-where-head` → `[]`.
  This is a snapshot, not a permanent property: re-measure before citing it.
- `refs/pull/63|64|97/head` still contain the blob. A fresh clone plus an explicit
  `git fetch origin '+refs/pull/*/head:refs/remotes/pr/*'` followed by the history
  scan yields exactly **one** hit, reported as a path only
  (`data/model-replay/<hex>.json`). The matched content is never printed or
  recorded.
- **What would invalidate the property**: a new live branch created from
  `pr/63|64|97` (or any branch, tag or PR head that contains `868fbc3`) restores
  reachability from a live ref; GitHub dropping the closed-PR refs would remove the
  residual, but that is outside our control. Either way, re-run the measurement
  above before the removal is cited again.
- The hit is fixture data, not a credential: the 64-hex file name is a synthetic
  replay request key.
- A default-refs scan (no PR refs fetched) reports zero findings, which is what CI
  and the release pipeline run.

### Tier

T3 — the surface Chief ruled on 2026-11-29: the diff touches
`.github/workflows/security.yml`, `.github/scripts/secret-scan-selftest.sh`,
`SECURITY.md`, `docs/security.md` and this ADR.

Not a frozen path: the change touches no `ledger.ts`, `verifier.ts`, `gates.ts`
or promotion file, so the frozen-path rule does not apply and no owner approval
follows from it. The T3 tier — and the owner approval that tier requires — comes
from the **surface ruling**, not from a frozen path: Chief classified the diff T3
on 2026-11-29 (`#100` comment `7251672880`, `06:08:30Z`) because it touches
`.github/workflows/security.yml`, `.github/scripts/secret-scan-selftest.sh`,
`SECURITY.md` and this ADR. The card is parked (`#100` `7251777120`) on that
tier's approval step; nothing about it is frozen-path-gated.

## Alternatives rejected

- **Keep the allowlist**: it silences a whole rule for a path shape forever, and
  the risk it covered now exists only in immutable closed-PR refs.
- **Widen it** (global allowlist or more rules/paths): hides more, not less.
- **Rewrite history to drop the blob**: destroys reviewable history to satisfy a
  property stricter than the gate, and the server-side PR refs would still hold
  the old objects, so it would not even meet the all-refs test.
- **Switch to `--no-git`/directory scanning**: weakens detection to satisfy a
  scan-scope definition — the wrong direction.

## Consequences

- A fixture with a 64-hex name raises a real finding again; that is the intended
  behaviour and the selftest enforces it.
- The single all-refs hit is documented here and in `SECURITY.md`, so a manual
  all-refs run by a responder is expected, not alarming.
