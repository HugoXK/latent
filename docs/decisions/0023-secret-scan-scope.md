# 0023 — Secret scanning covers live branches and tags, not closed-PR heads

- Status: accepted (T3; Security concurrence recorded in #100; Chief ruled the
  surface T3 on 2026-11-29 — relayed by Fledge Lead — because the diff touches
  `.github/workflows/security.yml`, `.github/scripts/secret-scan-selftest.sh`,
  `SECURITY.md` and this ADR). The change strictly tightens detection — the
  exemption is removed and a selftest case now fails if one is re-added — which is
  why the strictness is accepted.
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

## Residual

- `refs/pull/63|64|97/head` still contain the blob. A fresh clone plus an explicit
  `git fetch origin '+refs/pull/*/head:refs/remotes/pr/*'` followed by the history
  scan yields exactly **one** hit, reported as a path only
  (`data/model-replay/<hex>.json`). The matched content is never printed or
  recorded.
- The hit is fixture data, not a credential: the 64-hex file name is a synthetic
  replay request key.
- A default-refs scan (no PR refs fetched) reports zero findings, which is what CI
  and the release pipeline run.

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
