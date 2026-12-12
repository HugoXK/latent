# 0086 — The generated auth token is created inside the repository root, and only there

- Status: proposed (owner approval requested on #549)
- Date: 2026-12-07
- Decision owner: HugoXK
- Context issue: #539, with #164 and #454

## Context

`resolveAuthFromEnv` has three sources for the local bearer token: the
`LATENT_AUTH_TOKEN` value, the file named by `LATENT_AUTH_TOKEN_FILE`, and a
generated file at `data/runtime/auth-token` relative to the process `cwd`
(`DEFAULT_TOKEN_PATH`, `apps/server/src/auth.ts:20`; the containment guard that consumes it, `apps/server/src/auth.ts:108-136`). The first two are operator decisions. The
third is not: it is a branch that *writes*, and it follows whatever `cwd` the
process happened to start in.

`resolve()` normalises a path; it does not contain one. A server started from a
directory the operator did not choose therefore used to create a credential file,
and its parent directories, in that directory. The value is a bearer token for
the local API, written with mode `0600`, but the location was decided by an
accident of process startup.

## Decision

The generated-token branch is contained. `resolveAuthFromEnv` takes an explicit
`root`; before it creates any directory or file it refuses a default path that is
not `root` or below it, with `AUTH_TOKEN_FILE_OUTSIDE_ROOT`
(`AUTH_TOKEN_FILE_OUTSIDE_ROOT`, `apps/server/src/auth.ts:155-160`). The server passes its repository root, the
directory holding `pnpm-workspace.yaml`, computed from the module location
(`REPO_ROOT`, `apps/server/src/index.ts:183`) at the one startup call
(`resolveAuthFromEnv`, `apps/server/src/index.ts:2597`).

**Amended by `0100` (`#567`):** an embedder
that omits `root` no longer keeps `cwd` as a silent fallback -- that fallback was
a guard that could never fire. A generation call without `root` is refused with
`AUTH_ROOT_REQUIRED` before the default path is read or anything is written.

The refusal sits inside the "nothing is there yet" branch, not above it
(`readTokenFileIfPresent`, `apps/server/src/auth.ts:143`). A token that already
exists is read, not created, so a deployment that already has
`data/runtime/auth-token` under a `cwd` outside `root` keeps starting when it
states that `root`; `0100` records the no-root case. Refusing
it would be an outage in exactly the deployments this guard exists to protect,
and reading a file needs no containment decision.

`root` is passed through `resolve()` before the comparison so that a trailing
separator, a normal way to write a directory, cannot refuse a path that is inside
it.

## Alternatives

**Guard every source, including the reads.** Rejected. A token mounted at
`/run/secrets/...`, or a token file that already exists at the default path, is a
working deployment. The guard is about *creating* a credential in a location the
operator did not choose; a read has no such effect, and a refusal there turns a
working process into a startup outage.

**Contain the path but check after the read.** Rejected. `mkdirSync` runs before
the write, so a post-read check still leaves directories behind and races the
first start. The check has to precede the first side effect.

**A physical check: `realpathSync(dirname(path))`.** Rejected for this change.
The directory does not exist yet in the case the guard runs — a first start is
exactly when `data/runtime` is missing — so `realpathSync` throws `ENOENT` and
the check needs a walk to the nearest existing ancestor, which is a different,
larger mechanism. The lexical check is enough for the threat here: an operator's
`cwd` is not chosen by an attacker, and a symlinked `data` directory inside the
repository is an operator-created link, not an accidental path. The residual gap
is stated under Consequences rather than hidden.

**Require `LATENT_AUTH_TOKEN_FILE` and never generate.** Rejected for this
change. Local first start is the default deployment, and forcing every caller to
create a file first trades a contained write for a worse out-of-box experience.
The generated file is still the documented local default.

## Consequences

- A first start from a `cwd` outside the repository root now exits with
  `AUTH_TOKEN_FILE_OUTSIDE_ROOT` instead of writing a token elsewhere. The exit
  message names both the root and the refused path.
- An existing default-path token keeps being read wherever the process started,
  and a configured `LATENT_AUTH_TOKEN_FILE` outside the root is still read. The
  rule contains creation, not consumption.
- The check is lexical, so a symlinked `data` directory inside the repository can
  still resolve to a target outside it. That is an operator-created link inside
  the root, and it is out of scope for this decision; a physical check is the
  follow-up if symlinked runtime directories become supported.
- `configuredAuthToken` (generation off) keeps answering `null` for a missing
  token rather than raising the containment error: the public-exposure guard asks
  "did the operator configure one", not "may we write one".

## Risk and rollback

The risk is a deployment that legitimately wants a generated token outside the
repository root. There is none documented: the default path is defined relative
to `cwd`, and the server's `cwd` is the repository in every shipped path. If one
appears, the rollback is to pass a `root` that covers it, or to use
`LATENT_AUTH_TOKEN_FILE`, which is unguarded by design; do not move the guard back
above the read.

## Reconsider when

- A deployment ships a symlinked `data/` directory as a supported layout, which
  makes a physical containment check worthwhile.
- The server stops living three levels below the repository root, which changes
  what `REPO_ROOT` means.
- A hosted or container deployment generates its own token outside the checkout;
  that is a configured file, not a generated one, and belongs in
  `LATENT_AUTH_TOKEN_FILE`.
