# Baseline parity: `main` and the v0.3 line

This document is the evidence input for the decision issue #151 (W0-01). It records,
for each of the eight capability axes in #151's scope, whether the capability is on
`main`, on the v0.3 line, on both with a measured difference, or on neither — with
a blob sha per file per line. It does not pick a baseline and does not choose an
adoption per axis; that is the Owner's decision on #151.

## Pins

| Line | Ref | Blob shas read from |
|---|---|---|
| `main` | `dbcb344c7e135d546c84cd9886f559269dafdec2` | the tree at that commit |
| v0.3 | `9d660676684f5f35be3e90bdcfee49f6fc5effe6` | the tree at that commit |

`main` is the tip measured on 2026-11-30 (the day the claim was posted). The v0.3
tip is the last commit of that line, reached by the single-parent walk in
[Commit reconciliation](#commit-reconciliation); it is not a branch name and no
local branch is required.

## Method

The lines diverged, so `compare` is not evidence for a path's presence: on a
diverged pair `files[].status` is unreliable (the same file can read `added` on
both sides). Each path below was therefore queried twice, once per line:

```sh
gh api "repos/HugoXK/latent/contents/<path>?ref=<line-sha>" --jq '.sha[0:12]'
```

A `404` is the measured statement "this line has no such file". Directory paths do
not return a blob sha; every directory was expanded to its files. All shas are blob
shas, not commit shas.

## The matrix

| Axis | Conclusion | `main` | v0.3 |
|---|---|---|---|
| auth | `v0.3-only` | `apps/server/src/index.ts@5191cc5edb54` has no auth code; `apps/server/test/auth.test.ts` 404 | `apps/server/src/index.ts@21a54fe3d45f`, `apps/server/test/auth.test.ts@0203317acb72`, `packages/client/src/index.ts@27646e7a6fe7`, `docs/decisions/0011-local-api-auth.md@3f4ba56b3dbb` |
| outcomes | `v0.3-only` | `data/fixtures/outcome/valid.json` 404, `packages/store/test/outcome.test.ts` 404 | `data/fixtures/outcome/valid.json@328afc416e30`, `data/fixtures/outcome/invalid.json@eab0766ca237`, `packages/store/test/outcome.test.ts@bb7ca1ccd465`, `packages/store/src/index.ts@49b8eabade50` |
| retrieval | `both-but-different` | `packages/retrieval/src/index.ts@96bb6a33cdbf` (library only; no consumer under `apps/`) | `packages/retrieval/src/index.ts@96bb6a33cdbf` plus `apps/server/src/index.ts@21a54fe3d45f` route `/v1/retrieval`, `apps/cli/src/index.ts@5cd72e2a5685` retrieval command |
| novelty | `both-but-different` | `packages/novelty/src/canon.ts@470b7a8cf934`, `render.ts@9ab97252aba9`, `index.ts@a7e06c39011f` | `canon.ts@0282a042abb7`, `render.ts@b16c38c3a113`, `index.ts@6fcef6b27900` |
| UI | `v0.3-only` | `apps/server/public/` 404; `apps/server/test/ui.test.ts` 404 | `apps/server/public/index.html@cf8943330342`, `app.js@8c18a8e8d61a`, `style.css@cf25fe9c8fcf`, `apps/server/test/ui.test.ts@dc0e91c40c05` |
| CLI `--json` | `both-but-different` | `apps/cli/src/index.ts@a6a18d4b357d` (733 lines, `--json`/`--format json` present), `apps/cli/test/cli.test.ts@d2c2da1cc647` | `apps/cli/src/index.ts@5cd72e2a5685` (1423 lines, same flags, more commands), `apps/cli/test/cli.test.ts@8db9fa984614` |
| FlyBot | `both-but-different` | `data/fixtures/runtime/flybot-contract.json@78e6e3fcaa6e`, `packages/adapters/src/http-runtime.ts@e4d0296b9db9`, `packages/adapters/test/http-runtime.test.ts@500e92781aab` | same fixture `@78e6e3fcaa6e`, `http-runtime.ts@508899f720f8`, `http-runtime.test.ts@286f2812e5d4` |
| snapshots | `both-but-different` | `packages/core/src/snapshots.ts@889de2fb4f86`, `packages/core/test/snapshots.test.ts@cef55ba0a3f5` | `packages/core/src/snapshots.ts@b414a60f2a7e`, test identical `@cef55ba0a3f5`, `docs/decisions/0018-snapshots-and-retrieval.md@d86620928873` |

No axis is `main-only` and none is `neither`.

## What the difference is, per row

- **auth** — v0.3 adds a token check, a scope pre-handler and the CSRF/rate-limit
  layer to `apps/server/src/index.ts`, plus a typed client and an auth test. `main`'s
  server has no authentication code at all; the three auth files it lacks are the
  evidence, not the file sizes.
- **outcomes** — v0.3 ships immutable outcome fixtures, an outcome/suggestion store
  API (`packages/store/src/index.ts@49b8eabade50` against `main`'s
  `@0db4ab1dfdd9`) and a calibration ADR. `main` has no `data/fixtures/outcome/`
  and no outcome test. Numbering note: v0.3's `docs/decisions/0009` is
  `outcome-calibration`, `main`'s `0009` is `brief-collisions` — the two lines
  reuse the same numbers for different decisions.
- **retrieval** — the six library files are byte-identical on both lines
  (`bm25@982906a36e5b`, `corpus@609d250c220a`, `embeddings@4133963468f8`,
  `index@96bb6a33cdbf`, `rerank@242e534190db`, `tokenize@e94bab4b4acd`). v0.3 is
  the only line that wires it: `POST /v1/retrieval` in the server and a retrieval
  command in the CLI; `main` has no reference to the package outside itself.
- **novelty** — `blast`, `collision`, `graph` and `types` are identical. `main`'s
  `canon.ts` normalises with a single linear code-point loop (the fix for a
  polynomial-ReDoS sink in the regex form), while v0.3 keeps the
  `replace(/[^\p{L}\p{N}]+/gu, "-")` form. `main`'s `render.ts` escapes Markdown
  cells through `escapeMarkdownCell` from `@latent/core`; v0.3 does not import it.
  The `index.ts` difference is the import layout and docstring.
- **UI** — v0.3 serves a no-build local UI (three static files plus `ui.test.ts`);
  `main` has no `apps/server/public/` directory.
- **CLI `--json`** — both lines parse a `--json` boolean and a `--format json`
  option. v0.3's CLI is roughly twice the size and adds the commands built on the
  other axes (novelty, retrieval, …); `main`'s is the smaller command set. The flag
  semantics are not identical, so this is a difference, not a copy.
- **FlyBot** — the contract fixture is byte-identical on both lines
  (`@78e6e3fcaa6e`), and both replay it through the adapter test. The adapter and
  its test differ (`http-runtime.ts@e4d0296b9db9` vs `@508899f720f8`): `main`'s
  suite is larger (the no-network and determinism cases grew on `main`), v0.3's is
  the smaller original.
- **snapshots** — v0.3 aliases the generated `SourceSnapshot` schema type and adds
  `content_type` and `schema_version` to `createSnapshot()`; `main` defines a
  hand-written `ContentSnapshot` interface with the older field set. The test file
  is byte-identical (`@cef55ba0a3f5`) and the v0.3-only ADR 0018 records the
  snapshot/retrieval decision.

## Commit reconciliation

How `9d660676` was determined to be the v0.3 tip, and how the counts in #151 relate.

1. **Single-parent walk.** Starting at `9d660676` and following `.parents[0]` with
   `gh api repos/HugoXK/latent/commits/<sha>`, all 33 commits examined have exactly
   one parent; there is no merge commit on this line. "Examined" counts the 32
   commits `compare/6b5370cf...9d660676` reports as `ahead` plus the fork point
   `6b5370cf` the walk visits last. The walk leaves the line at that fork point,
   `6b5370cf` (`ci: review gate and PR checks`).
2. **`6b5370cf` is on `main`.** `gh api repos/HugoXK/latent/compare/dbcb344c...6b5370cf`
   returns `status=behind, ahead=0, behind=50` — i.e. the v0.3 line was forked from
   `6b5370cf`, which is an ancestor of the current `main`. The line owns every
   commit after that fork point.
3. **32 commits, not 25.** `compare/dbcb344c...9d660676` returns `diverged,
   ahead=32, behind=50`. Measured, the 32 split as **24 feature/test/ci/docs
   commits** plus **8 `chore: integration snapshot v0.3` commits** (`70fb9ea3`,
   `77f2f663`, `1050c6c3`, `d0c2acaf`, `debd0d10`, `37677905`, `71c76a34`,
   `32483d30` — the last is `chore: integration snapshot v0.3 (evidence ledger)`).
   A snapshot commit is bookkeeping, not shipped feature work, so it is counted in
   its own group and never in the feature group.

   The "25" in #151 is therefore not a group inside the 32 and is not reproducible
   from `origin`. Its stated provenance is the card's own Problem section — "Local
   `integration/v0.3` at `34cdc8d`, 25 commits ahead of its tracking ref" — i.e. a
   count taken **locally**, against a tracking ref that no longer exists:
   `origin/integration/v0.3` is deleted and `commits/34cdc8d` returns `422`. That
   makes it a measurement at a different point, not a subset of the 32; anyone who
   needs the number should use 32 ahead split 24 + 8, which the two commands above
   re-derive from `origin`.
4. **24 PRs vs 24 non-snapshot commits.** These are two different sets, not one
   set counted twice. Of the 24 PRs in #68–#91, **19 merged** and **5 were closed
   unmerged** (#75, #79, #83, #87, #90 — all stacked on another `agent/issue-*`
   head, not on the v0.3 tip). Each of the 5 duplicates a change already on the
   line through another PR (#75 vs #74, #79 vs #78, #83 vs #82, #87 vs #86) or
   landed as a direct commit (#90's BSL classifier is `b682ff1a`). Of the 24
   non-snapshot commits, **19 are linked to merged PRs** (`/commits/<sha>/pulls`)
   and **5 landed directly** on the integration branch with no linked PR:
   `b682ff1a`, `1ffdb9c6`, `66d94eb4`, `8232626d`, `e488136f`. The 19 line up one
   for one through that `/commits/<sha>/pulls` lookup: each of the 19 merged PRs
   resolves to exactly one commit on the line, and the 5 direct commits never had a
   PR. They do not line up through `merge_commit_sha`: the line was rebuilt, so
   18 of the 19 merge commits are not on it, and the one that is (`#91`'s) sits
   there only because it is the line's tip `9d660676`. So the commit side reads
   24 = 19 + 5 and the PR side reads 24 = 19 merged + 5 closed, with the same 19
   on both sides and a different 5.
5. **The local `34cdc8d` cannot be evidence.** `gh api
   repos/HugoXK/latent/commits/34cdc8d` returns `422 No commit found for SHA:
   34cdc8d` (measured 2026-11-30). It exists only in the Owner's local clone, so
   nothing here depends on it and no one needs to push it. Only commits reachable
   from `origin` were used.

## Re-verify

One command re-reads every row of the matrix; `MISSING` is the `404` case. Both
refs are pins, not moving tips: the Matrix is measured against `main` at
`dbcb344c`, and as of 2026-12-01 `commits/main` reads `dbdd6498`
(`compare/dbcb344c...dbdd6498` → `ahead=23`). Reading the moving tip instead would
compare rows measured against two different trees. To re-pin, set `MAIN` to the
sha the Matrix names and expect the `main` column to move with it.

```sh
blob() {  # $1 = path, $2 = ref; prints the blob sha or MISSING
  if out=$(gh api "repos/HugoXK/latent/contents/$1?ref=$2" --jq '.sha[0:12]' 2>/dev/null); then
    printf '%s' "$out"
  else
    echo MISSING
  fi
}
MAIN=dbcb344c7e135d546c84cd9886f559269dafdec2  # the Matrix pin, not commits/main
V03=9d660676684f5f35be3e90bdcfee49f6fc5effe6
for p in \
  apps/server/test/auth.test.ts packages/client/src/index.ts \
  data/fixtures/outcome/valid.json packages/store/test/outcome.test.ts \
  packages/retrieval/src/index.ts apps/server/src/index.ts \
  packages/novelty/src/canon.ts packages/novelty/src/render.ts \
  apps/server/public/index.html apps/server/test/ui.test.ts \
  apps/cli/src/index.ts apps/cli/test/cli.test.ts \
  data/fixtures/runtime/flybot-contract.json packages/adapters/src/http-runtime.ts \
  packages/core/src/snapshots.ts; do
  printf '%s\tmain=%s\tv03=%s\n' "$p" "$(blob "$p" "$MAIN")" "$(blob "$p" "$V03")"
done
```

The `if out=$(…)` form is there on purpose: `gh api` writes the `404`'s error body
to stdout *before* exiting non-zero, so the `$(… || echo MISSING)` shorthand prints
`{"message":"Not Found","documentation_url":…}MISSING` for a path a line does not
have.

The v0.3 tip is re-checked by the same single-parent walk described in step 1; the
`compare` counts by `gh api repos/HugoXK/latent/compare/dbcb344c...9d660676`.

## What this document does not decide

It records presence and difference only. Which line becomes the baseline, and which
axis is adopted, discarded or re-implemented, is the Owner decision recorded on
#151; no row here recommends one. Implementation reconciliation is a later card,
defined after that decision.
