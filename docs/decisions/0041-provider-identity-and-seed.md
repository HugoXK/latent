# 0041 — A replay pins who answered, and a usage row says so

- Status: accepted (T2; a PASS at the tip is the gate)
- Date: 2026-12-03
- Owner: HugoXK
- Issue: #180
- Decision owner: HugoXK (repository owner)
- Note on scope: #180 is delivered as two stacked pull requests. This decision
  covers both halves; the store half lands first because the adapter half reads
  the columns it adds.

## Context

A model call could not be reproduced, and a recorded answer could not be checked
against the call that supposedly produced it:

- `temperature: 0` was the whole reproducibility story. It is not: the provider
  keeps its own sampling state, and `seed` is the documented knob for it.
  `grep -rn "seed" packages/adapters/src/model-reconstructor.ts` → 0 hits before
  this change, so a replay re-ran the sampler and compared the text.
- `modelRequestKey` hashed the request body, so a fixture only proved that *some*
  body produced *some* output. Change the endpoint or the model alias and the
  fixture still resolved, because the recorded file did not say who was asked.
- `model_usage` (ADR-0035) recorded the model alias, the tokens and the cost, so
  "what did this idea cost, and who answered" could not be answered either.
  `grep -n "provider_host\|seed" packages/store/src/index.ts` → 0 hits.

The failure mode is not a crash. It is a `verified`-looking replay that quietly
came from a different provider, which is exactly the class of fabricated evidence
[AGENTS.md](../../AGENTS.md) rule 2 forbids.

## Decision

**Every request carries a `seed`; every fixture records the identity it was
recorded under; every usage row records the host that answered and the seed it was
asked with. A replay whose identity does not match refuses, naming the field.**

### The seed is pinned or drawn once

`ModelReconstructor` sends `seed` on every call. The value is the `seed` option
when given, otherwise `crypto.randomInt` drawn once per reconstructor instance,
so a retry inside one run reuses the same seed and two runs do not pretend to be
the same run. `LATENT_MODEL_SEED` is read in exactly one place,
`reconstructorFromEnv()`, because a seed parsed in two places disagrees on the
bad input: the constructor would draw a random seed for a typo while the factory
refused it. A non-numeric `LATENT_MODEL_SEED` is a startup refusal, not a
silently ignored variable, and a `seed` option that is not a non-negative safe
integer is refused with the value named. `seed` and `identity` are readable on the instance so a caller can print
what it used.

### The fixture records a host, never a URL

`ModelReplayFixture.provider: {name, base_url_host, model, temperature, seed}`.
`base_url_host` is the host only: a URL can carry a query string and a key, and a
fixture is committed to git. When a fixture has a `provider` block and the live
identity differs, the replay throws `MODEL_REPLAY_MISMATCH` naming the fields that
differ, instead of returning the recorded answer. A recorded `"unknown"` host or a
`null` seed means "not recorded" and is not compared, so a fixture written before
this decision still replays.

### The seed is deliberately not part of the request key

`modelRequestKey` keeps hashing the request body, and the body includes the seed,
but the key is computed from the same fields as before. Putting the seed in the
key would turn a wrong seed into a `REPLAY_FIXTURE_MISSING` cache miss, which hides
the cause; the identity check reports it as a mismatch instead. It also keeps every
existing fixture resolvable.

### Migration

`USAGE_PROVIDER_SCHEMA` appends to `MIGRATIONS`:

```sql
ALTER TABLE model_usage ADD COLUMN provider_host TEXT NOT NULL DEFAULT 'unknown';
ALTER TABLE model_usage ADD COLUMN seed INTEGER;
```

`PRAGMA user_version` moves 5 → 6. Old rows read back as `'unknown'` and `NULL`:
a request nobody recorded an identity for is not retroactively assigned one.
`Store.listModelUsage()` returns the rows with the columns typed, in `at, id`
order, under the same `jobId` / `day` filter the summary uses (`UsageQuery` has
no `since` or `limit` today, and this change does not add them).

## Alternatives

- **Hash the seed into `modelRequestKey`.** Rejected: it voids every fixture on
  disk and reports a wrong seed as a missing fixture, which is a worse diagnostic
  for the same refusal.
- **Compare only the model alias.** Rejected: that is the current false pass. The
  endpoint and the sampler are as much a part of "who answered" as the alias.
- **Record the full base URL.** Rejected: a URL is a place a key can leak into a
  committed fixture. The host is enough to tell a local runtime from an upstream,
  and the key names the model.
- **Backfill old usage rows with the current provider.** Rejected: inventing an
  identity for a request that was never recorded is exactly the fabrication this
  decision exists to stop.

## Consequences

- A replay recorded before this decision still works; it simply makes no identity
  claim, and the fixture says so.
- A caller who wants a reproducible run sets `LATENT_MODEL_SEED` and gets the same
  body twice. The columns make "which host, which seed" answerable; no CLI
  command reads them yet, so that answer needs its own card.
- `model_usage` grows two columns; the schema version moves, so the migration
  tests that pin `schemaVersion()` and the v4 shape move with it.
- `Store.record()` refuses a host-shaped-URL, an empty host and a non-integer
  seed, so the column contract is enforced rather than only documented.
- The seed is visible in the request body, so it appears in a fixture's key
  material. It is a sampling parameter, not a secret.

### Tier

T2 — the change adds a migration to the store schema (`user_version` 5 → 6).
It is not a frozen path (ledger, verifier, gate engine, promotion rule), so
owner approval beyond the ADR review is not required.

## Risk and rollback

The migration is additive and the store still writes a row when the adapter passes
no identity (`'unknown'` / `NULL`), so the two stacked pull requests can land in
either order without a broken intermediate state on disk.

Rollback after a merge: revert the adapter half first (the store keeps accepting
rows without an identity), then drop the two columns with a forward migration —
`ALTER TABLE model_usage DROP COLUMN provider_host` / `DROP COLUMN seed` and
`PRAGMA user_version` back to 5. Dropping a column is destructive for anything
that already recorded a real identity, so the rollback is a decision, not a
routine revert.

## Reconsider when

- The provider exposes a documented `system_fingerprint`; record it beside the
  seed rather than instead of it.
- A second adapter needs a different identity field set; then the identity object
  becomes a per-adapter port instead of one shared shape.
- A replay needs to be *accepted* across a seed change (a "close enough" mode);
  that requires a separate decision, because it weakens the refusal above.
