store: record which provider answered, and with which seed (#180)

`model_usage` recorded the model alias, the tokens and the cost, so two runs of
`latent model usage` could not tell a pinned local run from an upstream call that
quietly changed endpoint or sampling seed.

The table gains `provider_host` (host only, never a URL, a query string or a key)
and `seed`. The migration backfills old rows with `'unknown'` and `NULL` instead of
inventing an identity for a request nobody recorded, and
`Store.listModelUsage()` reads the columns back in `at, id` order with the same
`jobId` / `day` filter the summary uses; there is no `since` or `limit` in
`UsageQuery` and this change adds neither.

Store schema version moves 5 → 6; the migration tests that pin the version and the
v4 shape follow it, and the `schema-shape` / `owner-scope` line pins in
`docs/invariants.md` are re-rendered against the new `store/src/index.ts`.
