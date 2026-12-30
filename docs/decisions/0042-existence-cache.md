# 0042 — An existence check either answers or demotes the claim

- Status: accepted for the library half (T2; a PASS at the tip is the gate). The
  application wiring is a T3 follow-up and is not part of this decision.
- Date: 2026-12-03
- Owner: HugoXK
- Issue: #176
- Decision owner: HugoXK (repository owner)

## Context

The existence port only knew how to ask about a registry part and a paper, and
every other source kind escaped it:

- `ExistenceKind` was `"part" | "paper" | "doi"` and `existenceKind()` returned
  `null` for `web`, `wiki`, `dataset` and `experiment`
  (`existenceKind`, `packages/core/src/existence.ts:33-35` before this change).
- `checkClaimExistence` did `if (!kind) continue;`, so a claim whose only source
  was a blog URL was checked against nothing and stayed `verified`. A fabricated
  URL could not be caught by the one check that exists to catch it.
- The cache had no expiry. One `exists: null` — a registry outage, a timeout —
  was remembered for the life of the process, so a claim stayed `inferred` long
  after the registry came back.
- There was no mutex. `verifyEvidence` runs `checkClaimExistence` for every claim
  in parallel (`checkClaimExistence`, `packages/core/src/evidence.ts:56-60`), so N claims meant N
  simultaneous upstream requests.

Measured before the change: a `verified` claim with
`sources: [{kind: "web", url: "https://example.org/blog/fake-post?utm_source=newsletter"}]`
produced `existenceKind(web) = null`, `results = []`, `ok = true`, and
`applyExistence` returned `status: "verified"`.

## Decision

**Every source that names an object outside the document is checked. A check that
cannot answer demotes the claim instead of releasing it, and the cache is bounded
in both time and concurrency.**

### Every external source has a kind

`ExistenceKind` grows to `"part" | "paper" | "doi" | "web" | "wiki" | "dataset" |
"experiment"`, and `existenceKind()` maps `registry → part`, `paper → paper`,
`wiki → wiki`, `dataset → dataset`, `web → web`, `experiment → experiment`.
`expert` stays unmapped on purpose: a person is not a record a provider can look
up, and the source carries no URL. The mapping is a table, so an unmapped source
kind returns `null` and is skipped — the four kinds above are the ones that carry
an external object.

### The demotion says which failure it is

`applyExistence` only ever demotes, and it distinguishes three cases:

| result | claim status | why |
|---|---|---|
| `exists: false` | `unsupported` | the object is provably missing |
| `failed: true` (provider threw or is offline) | `unknown` | nobody answered; "missing" would be a lie |
| `exists: null` (answered, cannot conclude) | `inferred` | the source is not evidence, but not falsified |

A missing object wins over an unanswered one when a claim has both. `verified`
still means "a source span supports it and a verifier passed"; the existence check
can only take that away.

### TTL, negative cache and single-flight

`CachedExistenceProvider` keeps an `expires_at` on every entry. A definitive
answer (true or false) lives `ttlMs` (default 10 minutes); an `exists: null`
answer lives `negativeTtlMs` (default 60 seconds), so an outage ages out much
faster than a fact. Both are configurable and the clock is injectable, because a
TTL tested against wall time is a flaky test.

The same query asked twice at once shares one in-flight promise (single-flight),
and the provider sends at most `maxConcurrent` requests at a time (default 4); the
rest queue and take a freed slot. A provider failure is never cached, so the next
call retries.

### A failure is not a log of the URL

`checkClaimExistence` catches a provider throw, records the result as
`failed: true` with the provider's reason, and emits one line through an optional
`log` hook: `existence check failed for web example.org: <reason>`. The full URL
is never written: it can carry a query string, a token or a private path, and a log
line is a place it would live forever. The reason string is redacted the same way,
and the brief-facing validator
(`existenceValidator(checks)`, forwarded by the compiler at
`packages/core/src/compiler.ts`) names the claim, the issue code and the host
only.

## Alternatives

- **Treat a web source as "no object to check" and keep passing it.** Rejected:
  that is the current false pass, and the card's whole point (AGENTS.md rule 2 —
  never fabricate evidence).
- **Map `expert` to a kind.** Rejected: there is no identifier to ask about, and
  an obvious `null` would either be a pass (the bug) or a permanent demotion for
  every claim that cites a person.
- **One TTL for both answers.** Rejected: a definitive answer is a fact and can be
  cached for minutes; a null is a symptom and must expire quickly, otherwise the
  cache itself becomes the outage.
- **Cache the failure like a null.** Rejected: a throw means the check did not
  run, so caching it would extend the damage of a transient error.
- **Rely on `rateLimitMs` for concurrency.** Rejected: sleeping between calls
  serialises nothing and a parallel caller walks straight past it.

## Consequences

- A claim whose only source is a fake URL now compiles as `inferred`, and the
  brief's existence validator fails with the host named. That is a behaviour
  change for callers that supplied an existence provider and expected a pass;
  `packages/core/test/existence.test.ts` covers the new answer.
- An offline provider now yields `unknown` rather than `unsupported`: the claim
  was never contradicted, it simply was not checked.
- The provider keeps a process-local cache. Restarting the local server forgets
  every TTL, which is acceptable for a local-first store (ADR-0004) and is why
  the cache is a port rather than a store table.
- No schema, migration or fixture changes: the port and the cache are runtime
  only. `existenceValidator` fills a validator the compiler already accepted.

### Tier

T2 by surface, and the frozen-path question is recorded here instead of being
asserted away.

`packages/core/src/existence.ts` is the existence verifier, listed as verifier 3
in `docs/architecture.md`, and issue #176's own governance line records
it as a frozen path ("frozen path：是（verifier）"). Under
`docs/code-standards.md:68` that makes a change to it T3, and the `owner approval`
rule requires the ADR to name the path and record the approval with a comment id rather than
assert that none is owed. Two other repository records say it is not a frozen
path — Security's comment `7356916605` on pull #336 and the first review of that
pull, `6156292474` — so the records disagree and this ADR does not settle the
disagreement by itself.

What this change does at this head, stated so the tier can be read off it:

- The library's accept set changes: `web`, `wiki`, `dataset` and `experiment`
  are no longer skipped, and a provider answer now demotes a claim instead of
  releasing it.
- The product's verdicts do not change: `packages/core/src/application.ts`
  supplies no provider and `packages/core/src/compiler.ts:206-210` still emits `existence` = `skipped` / "not implemented in v0.2", so no compiled brief or spec
  reaches `applyExistence` and none changes its answer.

The step that would change a compiled brief — passing a provider in
`application.ts` and forwarding `existenceValidator` into the compiler — is not
in this pull request. It is a T3 change to a frozen path, it is named as the
follow-up on #176, and it needs the `Owner approval` rule in `docs/code-standards.md:133`
to apply. This pull request therefore carries `Refs #176`, not `Fixes #176`: it
does not close a card whose acceptance criterion is that the reason is visible in
the brief, and it does not claim an approval it does not have.

## Risk and rollback

The change is additive at the public surface: new kinds, a new options object, an
optional `failed` field and two new exports. The one behavioural change is the
demotion of web/wiki/dataset/experiment sources.

Rollback after a merge: revert the commit. The cache is in memory only, so there
is no migration to reverse and no row to repair; a revert restores the old
skip-and-pass behaviour, which is exactly the bug this decision removes, so it
needs a new issue rather than a quiet revert.

## Reconsider when

- A real HTTP provider lands; then the concurrency limit must also bound its
  socket pool, and `maxConcurrent` becomes its setting rather than ours.
- An existence answer needs to survive a restart; that moves the cache into the
  store and needs its own schema and retention decision.
- A source kind is added without an external object; add it to the table with a
  comment, do not let the default swallow it.

## Follow-up — #782

`#782` wires `ApplicationOptions.existence` through `verifyEvidence` and forwards `existenceValidator` to the compiler; a compiled brief reports `pass` or `fail` when a provider is injected, absent stays `skipped`, and no frozen file changes.
