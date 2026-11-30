# 0030 — A model reply's fence is unwrapped by one shared helper, both fence characters, fail-closed

- Status: accepted (T2; a PASS at the tip and the owner's merge are the gate)
- Date: 2026-12-01
- Decision owner: HugoXK (repository owner)
- Context issue: #139

## Context

Two independent consumers of a model reply unwrapped a code fence, each in its own
way, and neither read CommonMark's tilde fence:

- `packages/adapters/src/model-reconstructor.ts:442-446` matched only
  `/^```(?:json)?\s*([\s\S]*?)\s*```$/i`. A `~~~json … ~~~` reply was not
  unwrapped, `JSON.parse` threw, and after the single repair attempt the whole
  `develop` job failed with `MODEL_INVALID_OUTPUT` / `response is not valid JSON`
  on a payload that was valid.
- `packages/core/src/verifier.ts:309-313` stripped the opening and closing
  backtick runs with two independent replaces. A tilde-fenced verdict was not
  stripped at all and fell into the catch, so the claim was recorded
  `supported: false, reason: "model returned invalid JSON"` — a verdict the model
  actually gave was demoted to unsupported. The same two-sided strip is the worse
  direction the other way: an **unclosed** ```` ```json ```` opener had its marker
  removed and the JSON underneath parsed, so a truncated reply was read as a
  verdict (measured: `supported: true` on `main` `c4005b042`).

The failure direction was fail-closed on the ledger, but the record still said the
model could not be understood when it could, and the adapter lost a job outright.

## Decision

1. **One helper, one reading.** `packages/core/src/fences.ts` exports
   `stripCodeFences(text)`, re-exported from `@latent/core` and used by both call
   sites. The adapter's local `stripFences` and the verifier's two replaces are
   deleted; no second regex lives beside the helper.
2. **Both fence characters, CommonMark's run rule.** An opener is a run of three
   or more backticks **or** three or more tildes, indented at most three spaces,
   with an optional info string; it is closed by a run of the **same** character
   at least as long as the opener that holds nothing but spaces after it (the rule
   ADR `0025` pinned for the review gate in `#140`). Four leading spaces or a tab
   make the run an indented code block, not a fence.
3. **Fail-closed, no partial unwrap.** If the opener is malformed, the closer
   never arrives, the closer uses the other character, the closer is shorter than
   the opener, or prose follows the closing fence, the text is returned with its
   surrounding whitespace trimmed and the fence markers left in place. `JSON.parse`
   then fails, so a truncated reply is `MODEL_INVALID_OUTPUT` in the adapter and
   `supported: false, reason: "model returned invalid JSON"` in the verifier —
   never a half-read verdict. Nothing is extracted from the middle of the text.
4. **Single-line fences keep the old reading.** A one-line
   ```` ```json{"a":1}``` ```` is not a CommonMark block, but the two-sided strip
   the verifier used read it, so the helper still reads it. Keeping a working
   input working is not a scope increase; it is why this is a helper and not a
   stricter grammar.
5. **Scope.** Claim semantics, the `ClaimVerification` shape, the `verifier`
   string (`model-span-v1`), the prompt and the repair attempt are unchanged.
   Nothing renders Markdown, and no stored claim is re-verified.

## Alternatives

- **Two more regexes, one per site.** Rejected: the issue asks for one shared
  helper, and the two sites already drifted into different behaviour (one
  two-sided, one whole-match), which is the defect class being fixed.
- **A CommonMark dependency.** Rejected: a parser is far more than an unwrapper,
  and the repository does not take a dependency for a 40-line read.
- **Extract the first `{` … last `}` as a fallback.** Rejected: it invents JSON
  out of prose and would let a truncated reply pass. Explicitly listed as a
  non-goal in `#139`.
- **Keep the verifier's two-sided strip and only add tilde support.** Rejected:
  it preserves the measured partial-unwrap hole (unclosed backtick opener read as
  a verdict), which the acceptance criteria call out.

## Consequences

- A `~~~json … ~~~` reply now produces the same reconstruction as the
  backtick-wrapped one, and a tilde-fenced verdict keeps the model's answer
  instead of demoting it.
- A truncated reply is now rejected at both sites where one site used to accept
  it. That is a deliberate behaviour change for the verifier, pinned by
  `test_the_model_verifier_fails_closed_on_an_unclosed_backtick_fence`.
- The helper is a line scanner: a fence inside an HTML comment or inside another
  fence is out of scope, as in ADR `0025`. A fence whose closing run is followed
  by prose is not unwrapped, so a chatty model reply keeps failing closed rather
  than being read.
- `stripCodeFences` joins the public `@latent/core` surface; it is a pure
  string→string function with no state and no I/O.

## Risk and rollback

The change touches `packages/core/src/verifier.ts`, a frozen path (`AGENTS.md`
hard rule 5), so it carries this ADR and needs a PASS at the tip; the merge is the
repository owner's own action (`HugoXK`). It does **not** touch the ledger, the
gate engine or the promotion rule, and it cannot make an unsupported claim
`verified`: the only new acceptances are well-formed tilde fences, and every
malformed shape still fails closed.

Rollback is one revert: restore the two local strips and drop
`packages/core/src/fences.ts`. No persisted data changes shape, so a rollback
needs no migration.

## Reconsider when

- A model produces a fence shape the helper rejects as malformed but a human
  reads as intended (for example an info string with spaces, or a close followed
  by a second fenced block). Then the helper's grammar needs a case, not a
  per-site regex.
- The adapter and the verifier ever need different readings again; that would be
  the signal to split the helper by consumer rather than grow it.

Written-by: Latent Dev 1
