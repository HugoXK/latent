# 0048 — A package ships compiled `dist/`, and the schemas travel inside it

- Status: accepted (T2; a PASS at the tip is the gate)
- Date: 2026-12-04
- Owner: HugoXK
- Issue: #204 (with #205 as the second commit of the same slice)
- Numbering: `0046` is `#182`'s verifier-ensemble record, open in `#373`;
  `0047` is `#177`'s collision semantics, merged the same day as this record
  was written. This one moved to `0048` rather than share the number.

## Context

Every package's `main` and `exports` pointed at `./src/index.ts`
(`packages/core/package.json:6-8`, `exports` had the same shape in all of them), and the
only runner was `tsx`. That works while the repository is the deployment unit and
fails the moment it is not:

- `node` cannot load `.ts`, and nothing in the tree emitted `.js`, so there was
  no artefact a plain Node process could start.
- `pnpm pack` produced a tarball whose entry point did not exist for any consumer
  outside the workspace.
- `packages/core/src/schema.ts` read `data/schemas/` through
  `new URL("../../../data/schemas/", import.meta.url)`. From an installed
  package that resolves to `node_modules/../data/schemas`, which no tarball
  carries; the loader's own comment deferred this to "a v0.3 packaging task".
  Measured on the base tip: the packed `@latent/core` imported, then threw
  `ENOENT … /node_modules/data/schemas/fragment.schema.json` on first use.

## Decision

1. **One `tsc -b` build, no bundler.** Each package owns a
   `tsconfig.build.json` (`composite`, `declaration`, `outDir: dist`,
   `rootDir: src`) and declares project references to the workspace packages it
   imports. The root `tsconfig.build.json` is a solution file; `pnpm build` is
   `tsc -b` followed by a schema copy. `tsc` keeps relative specifiers verbatim,
   so the output is plain ESM with no runtime helper.
2. **Three export conditions, one resolution rule.** `exports["."]` lists
   `types` → `./dist/index.d.ts`, `development` → `./src/index.ts`, `default` →
   `./dist/index.js`. `tsx` selects `development`; plain `node` selects
   `default`. Tests and `pnpm dev` therefore keep running source with no build,
   and production never loads a `.ts` file.
3. **The schemas are part of the artefact.** `pnpm build` copies
   `data/schemas/*.json` to `packages/core/dist/schemas/`, and the loader prefers
   that directory, falling back to the repository path so an unbuilt checkout
   is unaffected. `data/schemas/` stays canonical (AGENTS rule 3); the copy is
   generated, not edited.
4. **Reproducibility is asserted, not assumed.** Two `pnpm build`s of the same
   tree produce identical `dist/` hashes, and two `pnpm pack`s at a fixed
   `SOURCE_DATE_EPOCH` produce identical tarballs. `scripts/check-pack.mjs`
   checks both, and imports the packed tree to prove the artefact runs.
5. **The container is the same build.** A multi-stage `Dockerfile` runs
   `pnpm install --frozen-lockfile` and `pnpm build`, then copies the compiled
   tree into `node:22-slim` and runs as `USER node`. The runtime command loads
   only `dist`. The image copies the build stage's `node_modules` unpruned, so
   `tsx` and TypeScript are still on disk; they are never loaded at runtime.

## Consequences

- `packages/*/package.json` and `apps/*/package.json` gained `dist` paths and a
  `tsconfig.build.json`; `dist/` is generated and must stay untracked.
- Any new package needs a `tsconfig.build.json` and a reference from the
  solution file, or it silently does not build. `scripts/check-pack.mjs` fails
  loudly for the two packages it covers.
- The `development` condition is what keeps the fast test loop. Removing it
  would make every `pnpm test` depend on a prior build.
- Docker is optional: where a daemon is unavailable, AC4 records `Not run:` with
  the reason instead of claiming a green image.

## Risk and rollback

The risk is a divergence between source-loaded tests and `dist`-loaded
production, where a test passes on `src` and the artefact differs. The
`check-pack` import is the guard: it runs the packed output, not `src`. Rolling
back is deleting the build configs and restoring `main`/`exports` to
`./src/index.ts`; no runtime semantics moved, and the schema loader's fallback
keeps the repository path working either way.

## Reconsider when

- A package needs to ship a non-TypeScript asset that is not a schema.
- The workspace grows past the point where one `tsc -b` is fast enough, which is
  the trigger to shard the solution file rather than to add a bundler.
