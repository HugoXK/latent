# 0036 — A contradicted claim blocks the brief and the spec

- Status: accepted (T3 on the frozen-path axis; a PASS at the tip and the owner
  approval recorded at that tip are the gates)
- Date: 2026-12-02
- Owner: HugoXK
- Issue: #161
- Decision owner: HugoXK (repository owner), through delegated sprint authority;
  the approval is recorded as
  `Owner approval — 962a1027d1ff7648e539a3bb8deeced655ebcf16 — by Chief (delegated)`
  in comment `7322845572` (`2026-12-01T19:27:22Z`); the author does not sign it.
- Note on numbering: `0034-reconstruct-output-schema.md` landed with `#302`/`#181`
  and `0035-spend-accounting.md` with `#303`, both before this work branched at
  `47b92922`, so the next free number was `0036`.

## Context

At `47b92922` the blocking judgement honoured exactly one status:

- `blocksBrief` (`packages/core/src/ledger.ts:57-59`) returned
  `claim.status === "unsupported"`.
- `contradictedClaims` (`packages/core/src/ledger.ts:61-63`) had no caller:
  `grep -rn "contradictedClaims" packages apps` printed one line, its own
  definition.
- `compileBrief` (`packages/core/src/compiler.ts:52`) and `compileSpec`
  (`packages/core/src/spec.ts`) both filtered with `blocksBrief`, so a
  rebutted claim was not an issue; `packages/core/src/compiler.ts` downgraded it to a
  `BriefRisk` row and the brief compiled. The application service verified the
  claims before compiling them (`verifyEvidence`, `packages/core/src/application.ts:761`) but the verifier only
  produces `verified`/`unsupported`, and no contradiction provider runs there.
- The laundering path was open in the other direction: `applyVerification`
  returns a claim unchanged unless it is `verified` (`packages/core/src/verifier.ts:519-528`),
  while `applyContradictions` sets `contradicted` unconditionally
  (`packages/core/src/contradiction.ts`). A claim the verifier had demoted to `unsupported`
  could be re-marked `contradicted` and become compilable again, because
  `contradicted` was not a blocking status.

The measured consequence, reproduced by `probe-161.mts` before this change: a
brief compiled from one contradicted claim with no evidence, the only trace a
`Contradicted claim:` risk row in the output.

## Decision

**A claim with `status === "contradicted"` blocks the brief and the spec, and it
is reported under its own code, `CONTRADICTED_CLAIMS: <ids>`.**

- `blocksBrief` returns true for `unsupported` and for `contradicted`
  (`packages/core/src/ledger.ts:57-59`). `unsupported` keeps its meaning; nothing is merged into
  that code.
- `compileBrief` and `compileSpec` assemble `UNSUPPORTED_CLAIMS: <ids>` from
  `status === "unsupported"` and `CONTRADICTED_CLAIMS: <ids>` from
  `contradictedClaims(claims)`. The second code exists so a CLI script or an API
  client can tell "no evidence" from "evidence against" without parsing prose.
- `contradictedClaims` becomes the single source of the contradicted ids in both
  paths; the sibling filter for `unsupported` is explicit rather than reusing
  `blocksBrief`, which would fold two statuses into one code.
- The contradicted `BriefRisk` row in `compiler.ts` is removed. A contradicted
  claim can no longer reach a compiled brief, so the row would be unreachable
  code; the risk table no longer needs to carry it.
- No new parameter, flag or `apps/` source change. The CLI and the server already
  call `application.compileBrief`; they inherit the judgement and report it
  themselves: exit `3` with `brief blocked` (`apps/cli/src/index.ts:3460`) + issues, and `422 BRIEF_VALIDATION_FAILED` with
  `details: error.issues` (`apps/server/src/index.ts:1833`).
>>>>>>> ad0ce04 (fix(cli): write retained media through a temp file and rename (#582))

## Alternatives

1. **Reuse `UNSUPPORTED_CLAIMS` for both statuses.** Rejected: the codes are the
   machine-readable contract for the two failures, and an audit that cannot
   separate "we have no evidence" from "the evidence contradicts us" loses the
   fact that matters most.
2. **Add a `compileBrief({ allowContradicted: true })` option or a
   `--allow-contradicted` CLI flag.** Rejected: a bypass switch re-opens the
   defect for callers that never asked for it, and AGENTS.md rule 2 makes the
   presence of a supporting source a property of the evidence, not of a flag.
3. **Keep compiling with the risk row, only mark the brief as risky.** Rejected:
   that is the current behaviour and the defect. A brief is a decision artefact;
   shipping one whose own text a source rebuts is fabrication with a footnote.
4. **Block in `compileBrief` only, leave the spec path as it is.** Rejected: the
   spec is the stricter artefact by design (`docs/architecture.md`); a rebutted
   claim that stops the brief but not the spec would let an implementation plan
   be built on it.

## Consequences

- A contradicted claim now fails both compilation paths with a distinct code;
  the caller must either drop the claim, resolve the contradiction, or record
  the claim as `unknown` again with the contradiction kept as history. That is
  deliberately harder than editing a risk row.
- The CLI and the server report the failure without a code change: exit `3` and
  `422` respectively, both carrying `CONTRADICTED_CLAIMS: <ids>`.
- `packages/core/src/replay-runner.ts:265` counts `blocksBrief` into the
  `unsupported` field. The reconstruct-output schema admits only `inferred` and
  `unknown` for a reconstructed claim (`data/schemas/reconstruct-output.schema.json`,
  `$defs.claim.status`), so a contradicted claim cannot reach that counter and
  its name stays accurate. If a schema later admits `contradicted` there, the
  count must be split rather than folded in.
- Rollback: revert the single commit; no schema, migration, configuration or data
  change is involved, and the three judgements are pure functions.

## Risk and rollback

- What this can break: a caller that relied on a brief being produced from a
  contradicted claim. The blast radius is one boolean in `blocksBrief` plus the
  issue assembly; the library's `blocksBrief` is exported, so a third party that
  used it as "unsupported only" now sees `contradicted` too — that is the
  intended contract, and the ADR is the record.
- Tier: the diff touches the ledger, the compiler and the spec. The card's
  assumption 3 argued T3 (a frozen judgement) and the Lead ruled T3 on the
  frozen-path axis (`7322939366`); the approval above — comment `7322845572`,
  `962a1027d1ff7648e539a3bb8deeced655ebcf16`, `2026-12-01T19:27:22Z` — is the
  record at the tip, and a new commit at the tip voids it. `AGENTS.md`'s tier
  table names the ledger under T2 and the dispatch carried `risk:T2`; the ruling
  overrides the label, so the gate is a PASS at the tip by a reviewer who is not
  the author *plus* the recorded approval.
- Frozen path: yes — the ledger (`packages/core/src/ledger.ts`, where
  `blocksBrief` widens) is a frozen path under `AGENTS.md` rule 5, so this change
  requires owner approval beyond the ADR review, and that approval is recorded in
  comment `7322845572`.
- Rollback is `git revert <sha>`; the tests that pin the new behaviour fail with
  the revert, which is the intended signal rather than a silent regression.

## Reconsider when

- A decision artefact that must *show* a rebutted claim alongside its
  contradiction becomes a product requirement. Then add a separate artefact type
  (for example a research log) rather than a flag on the brief.
- The reconstruct-output schema admits `contradicted`, which changes the replay
  count question above.
- A contradiction provider is wired into compilation, which would produce
  `contradicted` claims at the compile path rather than only through
  `applyContradictions`. That is issue `#161`'s non-goal 1, a separate decision
  about provider cost and caching.
