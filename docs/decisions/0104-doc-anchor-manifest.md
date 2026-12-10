# 0104 — The doc-anchor manifest lists every page, with no waiver list

- **Status:** proposed (lands with the change it describes)
- **Date:** 2026-12-10
- **Decision owner:** Latent Dev 1, required by review `6282360265` on `#642`
- **Context:** #642 (the `0083` blind spot), `#477` (the anchor gate), review
  `6282360265` on PR `#655`

## Context

`scripts/check-doc-anchors.ts` reads `path:line` citations only from the pages
named in `scripts/doc-anchors.json`. That made the manifest the gate's real
input, and it was hand-maintained: a page nobody added was never read, and the
gate still exited 0. `docs/decisions/0083-server-exposure.md` sat outside the
list that way, and when it was measured its six citations had all drifted.

The first attempt at a completeness gate kept a second array, `exclude`, for
pages that were not registered. Review `6282360265` measured why that shape
fails: 101 entries carried one byte-identical `why`, the checker accepted any
non-empty string, and a new page with a bogus citation was waived by copying five
lines. Eight pages already in that array had citations, and every one of them
failed its own anchor check (E-NOFILE, E-NONEEDLE, E-NEEDLE). A waiver list that
cannot tell "uncited" from "broken" is not a gate; it is a place to put the red.

## Decision

`scripts/doc-anchors.json` names every `docs/**/*.md` page. There is no waiver
array.

- A page in `files` is measured by `check-doc-anchors.ts`, exactly as before. A
  page with no citations costs one line and passes at `0 citations`, so
  registration is cheap for the 94 pages that carry none.
- A `docs/**/*.md` page absent from `files` is `E-UNREGISTERED`, named, exit 1.
- A `files` entry with no page behind it is `E-STALE`; a repeated entry is
  `E-DUPLICATE`; an entry that is not a non-empty `*.md` path is `E-MALFORMED`.
  A deletion is therefore noticed instead of inherited by the next page created
  under that name.
- `scripts/check-doc-anchor-manifest.ts` runs inside `pnpm test`, after the
  anchor gate, and has a `--self-test` whose cases state their own expectation.

Registering the pages exposed eight stale citations, which this change repairs
rather than waives: `docs/code-standards.md` and the decisions `0032`, `0034`,
`0043`, `0048`, `0052`, `0074` and `0101`. Each keeps its sentence; only the
path, the range or the needle span is corrected, and the corrected page is then
measured like every other listed page.

## Why not the waiver array

The array asked the checker to trust a prose string for the one thing the gate
cannot verify cheaply: whether the page is unmeasured or wrong. Registration asks
for nothing, because the anchor check already answers "how many citations, and do
they resolve". Total registration is the smaller rule and the stronger one: there
is no state in which a page is neither checked nor a known failure.

## Consequences

- Adding a docs page now costs one line in the manifest, not a review argument
  about whether it may be skipped. Forgetting the line is a red gate that names
  the page.
- A page whose citations rot turns `pnpm check` red. That is the intended cost:
  the alternative, seen eight times in this record's context, is a page whose
  citations rot silently.
- The manifest is append-mostly but not ordered; the check does not care about
  position, only membership.
- This does not widen what the gate measures: it decides which pages are read,
  not whether a needle resolves. The judgement order and the needle rule are
  unchanged, and their self-test fixtures are untouched.

## Tier

T2 (`risk:T2`): this changes which pages the doc-anchor gate reads and wires the
manifest check into `pnpm check`, so it carries the ADR obligation. It is not a
frozen path (ledger, verifier, gate engine, promotion rule), so owner approval
beyond the ADR review is not required. The frozen "gate engine" is the decision
engine in `packages/core`; what this change adds is the CI doc-anchor manifest
check (`scripts/check-doc-anchor-manifest.ts` over `scripts/doc-anchors.json`), a
publication-side completeness check that never votes on a gate verdict. The
anchor gate's judgement order and needle rule are unchanged; no page's citation
verdict moves except the eight stale pages this change repairs.

## Not decided here

- Whether the anchor gate should also read `verticals/**/*.md` or the repository
  root pages. Only `LESSONS.md` and `CHANGELOG.md` are registered from outside
  `docs/` today, because they already carried citations.
- A schedule for re-measuring pages after a rename. The `E-STALE` and
  `E-UNREGISTERED` codes make the drift visible; when it is repaired is a
  separate card.
