# 0105 — The declared tier may be raised by the touched paths, never lowered

- **Status:** proposed (lands with the change it describes)
- **Date:** 2026-12-13
- **Decision owner:** Latent Dev 1, required by the Product note on `#651`
  (2026-12-11, at `main d601e8e45d`: "build the table, do not take the reviewer is
  the only check exit")
- **Context:** #651, #639, #666; narrows one sentence of
  `docs/decisions/0072-one-invariant-one-enforcement-point.md` and of
  `docs/code-standards.md` §6

## Context

`docs/code-standards.md` §6 says the tier is "computed from the diff and the
touched paths, never from a label". The check behind that promise read only the
body: `TIER_RE` at `.github/scripts/pr_lint.py:33` over the `## Risk tier`
checklist, then the T2/T3 rows keyed on the declared value. Nothing compared the
declaration to the files, so `#639` merged declaring `T0` with `+9/-4` in
`apps/server/src/auth.ts` and no owner approval, and `#666` sat in the queue the
same way.

`0072` recorded why the check must not re-derive the tier:

> The script never computes a tier from a diff: that would be a second
> enforcement point for the same invariant.

That sentence is right about the requirement rows and wrong as a blanket. The
invariant `0072` protects is "a T2/T3 body names an ADR, a T3 body names an owner
approval"; a second place that *decides the requirements* would split that
invariant. Comparing the declaration with the paths does not decide a
requirement: it repairs the input the single enforcement point reads.

## Decision

`.github/scripts/pr_lint.py` carries a path→tier table (`PATH_TIERS`) and raises
the declared tier when the touched paths imply a higher one. It never lowers a
declared tier, and the T2/T3 rows still read exactly one value — the raised one.

- The table lists only paths the standards name: `apps/server/src/auth.ts`
  (`Auth`, the T3 row's first example), `packages/core/src/ledger.ts` (`Ledger`,
  the T2 row) and `data/schemas/` ("schema with a migration", T2).
- The other frozen paths — the gate engine, the verifiers, the promotion rule —
  are not keyed by file name. `docs/architecture.md` names the frozen paths but
  not their files, and a guessed entry goes red on legitimate diffs; a wrong
  table is worse than a short one.
- The failure names the path and both tiers:
  `apps/server/src/auth.ts needs T3 but the body declares T0`.
- A test asserts that every listed path still exists, so a rename breaks a test
  instead of silently dropping the check.
- `docs/code-standards.md` §6 keeps "computed from the diff and the touched
  paths, never from a label" and now states the one-directional rule: the paths
  may raise the declaration, never lower it, and no requirement is decided by a
  path alone.

## Consequences

- A body that under-declares its tier fails `pr-lint` before review, with the
  path named; `#639`'s shape and `#666`'s shape are both refused now.
- A body that over-declares still passes the tier comparison. The cost of an
  over-declaration is the extra ADR or owner row, which is the author's call and
  the reviewer's question — the table has no opinion on it.
- The table is deliberately incomplete. A file whose tier the standards do not
  name is not checked, and this record does not claim otherwise; extending the
  table is a separate change with its own evidence.
- `0072`'s sentence stays as the record of what it decided. This ADR narrows it
  for the one comparison above; the requirement rows remain single-source.
- This change is T2 by the standards' own table (it is gate coverage, with no
  runtime behaviour), which is why it carries an ADR and a PASS at the tip rather
  than owner approval.
