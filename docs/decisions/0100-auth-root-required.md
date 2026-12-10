# 0100 — A generated auth token needs a stated root; there is no `cwd` fallback

- Status: proposed (T3: a PASS at the tip and Owner approval are the gate)
- Date: 2026-12-09
- Decision owner: Latent Dev Lead, on the Owner's authority for the local API boundary
- Context issue: #567, with #539 and #164

## Context

`#539` added a containment guard to the one branch of `resolveAuthFromEnv` that
writes: before creating `data/runtime/auth-token`, it compares the resolved path
against `root` and refuses a path outside it with
`AUTH_TOKEN_FILE_OUTSIDE_ROOT`. The branch that runs when `root` was omitted
computed `const root = resolve(options.root ?? cwd)`, while the path itself was
`resolve(cwd, DEFAULT_TOKEN_PATH)`. The comparison was therefore against the
path's own parent: it could never fail. The guard protected the server (which
passes `REPO_ROOT`) and not an embedder that called
`resolveAuthFromEnv(env, { generate: true })` or simply `resolveAuthFromEnv(env)`.

A guard whose default makes it vacuous is worse than no guard: a caller reads
`root` in the signature and believes a boundary exists.

## Decision

**A write requires a stated boundary.** When a default-path token would be
generated and `options.root` is absent, empty or whitespace, `resolveAuthFromEnv`
throws
`AuthError("AUTH_ROOT_REQUIRED")` before it reads the default path or creates a
directory. `AUTH_ROOT_REQUIRED` is a member of `AuthErrorCode`.

**With generation enabled the default path also requires a root; configured
reads stay root-free.** `LATENT_AUTH=off`, an explicit `LATENT_AUTH_TOKEN`, a
`LATENT_AUTH_TOKEN_FILE` (including `/run/secrets/...`) and `generate: false`
keep their existing behaviour. With generation enabled the default path is read
only when a root is stated: without one the call throws `AUTH_ROOT_REQUIRED`
before it reads, because that path is the one this function writes and the
caller has named no boundary to contain it. A token that already exists is never
rewritten, and `AUTH_TOKEN_FILE_OUTSIDE_ROOT` still fires only when creating.

**The server does not change.** `apps/server/src/index.ts` already passes
`REPO_ROOT`, which contains the repository's `cwd`; only an embedder that forgot
`root` starts failing loudly instead of silently writing a credential wherever it
started.

## Alternatives

- **Keep `root ?? cwd` and log a warning.** Rejected by the Product decision on
  #567: the value still reads as protection, and an embedder still holds a guard
  that cannot fire. A log line does not make the write any safer.
- **Default `root` to the repository root discovered from the module path.**
  Rejected: `resolveAuthFromEnv` lives in a library module without a repository
  identity, and inventing one would make the boundary depend on installation
  layout rather than on the caller's stated intent.
- **Require `root` on every read, including a configured token file.** Rejected:
  a token mounted at `/run/secrets/...` is a working deployment the caller
  deliberately placed, and this ADR keeps that read root-free; only the default
  path -- the one this function writes -- is gated.
- **Physical containment (`realpathSync` of the parent).** Out of scope; `#549`
  records the lexical check as a known, documented limit.

## Consequences

- One existing embedder call shape (`resolveAuthFromEnv(env, { cwd })` with
  generation enabled) now throws. The error is typed and names the missing
  argument, so the fix is one option, not a mystery.
- Three merged tests that made exactly that call now pass `root: <the same cwd>`
  and keep their assertions; the new pinned behaviour lives in
  `apps/server/test/auth-root-default.test.ts`.
- The `root ?? cwd` expression remains only as a type-level fallback in a branch
  the guard has already proven reachable only with `root` defined; it is no
  longer a boundary.

## Risk and rollback

The change is a thrown `AuthError` before any filesystem write, so a failed start
leaves the disk exactly as it found it. The server's startup path already passes
`REPO_ROOT`, so a released deployment is unaffected. To roll back, restore the
`?? cwd` fallback and delete the new test; the guard returns to its vacuous
default, which is the defect this ADR records.

## Reconsider when

- A second supported embedder needs the library to pick a root itself: add an
  explicit repository-relative root there, not a silent `cwd` fallback.
- The default token path moves out of the working directory: the `root` argument
  and this refusal should be re-derived together.
