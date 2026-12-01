# 0028 — A fence opens from its container's content column, not from the margin

- Status: accepted (T2; a PASS at the tip is the gate)
- Date: 2026-11-30
- Owner: HugoXK
- Issue: #240
- Numbering: `0026` is taken by `#250` for `#232`, merged as `6c244ee`
  (`docs/decisions/0026-review-policy-authors.md`), and `0027` is unused; this ADR
  keeps `0028`, the number it was opened with, rather than renumbering a decision
  already under review.

## Context

`#231` bounded the *closing* run of a fence in `parse_verdict()`: a close line may
be indented at most three spaces, and the column is measured after
`expandtabs(4)`. The *opening* side was left alone, so an opener was accepted
whenever the stripped line matched `FENCE_RE`, whatever its indent.

That produced a fence no legal line could close. Measured on `main` at
`bd28098d1950` and again at `dbcb344c` (the file is byte-identical between them,
`sha256 99071aef8b29…`), calling `parse_verdict()` directly:

| body | `907e773c` (before #231) | at `dbcb344c` | expected |
|---|---|---|---|
| `"    ~~~\ncode\n    ~~~\n\nVerdict: PASS at <40hex>"` | `'PASS'` | `None` — **defect** | `'PASS'` |
| `"- item\n  ~~~\n  code\n  ~~~\n\nVerdict: PASS at <40hex>"` | `'PASS'` | `'PASS'` | `'PASS'` |
| `"- item\n    ~~~\n    Verdict: PASS at <40hex>\n    ~~~\n"` | `None` | `None` | `None` (fail-open control) |
| `"   ~~~\ncode\n   ~~~\n\nVerdict: PASS at <40hex>"` (3 spaces) | `'PASS'` | `'PASS'` | `'PASS'` |

The first row is the defect: in GFM a four-space line at the document margin is an
indented code block, not a fence, so GitHub renders the later verdict as a real
verdict while the gate reads `None`. The failure direction is fail-closed — a
legitimate PASS is dropped, never a bad PASS admitted — so the cost is usability:
a reviewer who quotes a fence with four spaces has to rewrite the comment to pass
the gate.

The third row is why this is not a one-line fix. Four spaces mean opposite things
in the two containers: at the margin they are code, inside a list item they are the
item's ordinary content. Clamping the opener to `indent <= 3` unconditionally would
turn that row from `None` into `'PASS'` — it would score a verdict GitHub renders
inside a fenced block, which is exactly the fail-open `#231` removed.

## Decision

1. **The container is the innermost open list item, or the document margin.**
   `parse_verdict()` keeps a stack of the content columns of the list items still
   open. A non-blank line that is outdented past an item's content column ends that
   item; a list marker pushes its content column, measured as the marker's indent
   plus the marker plus the one-to-four spaces after it (five or more spaces mean
   an indented code block inside the item, so its content starts one space past the
   marker). Blank lines end neither an item nor a fence.
2. **A fence opens only within three columns of its container.** At the margin that
   is the familiar `indent <= 3`; inside a list item it is
   `indent <= content_column + 3`, because a fence inside a container follows the
   same three-space allowance as one at the margin.
3. **A line four or more columns past its tracked container is code, not prose.**
   It cannot open a fence, and a `Verdict:` line in it does not score — the reader
   sees it as code, so the gate must too. That is what keeps a four-space block at
   the margin fail-closed while letting a verdict *after* it score. The bound is on
   what the scanner tracks, and the same bound now gates a list marker: a line only
   opens an item within three columns of its container, so a marker inside an
   indented code block stays code and the `Verdict:` line under it does not score,
   matching what GitHub renders (#248).
4. **The closing rule is untouched.** `review_gate.py`'s close condition still
   requires the same marker character, a run at least as long, `indent <= 3` after
   `expandtabs(4)`, and nothing after the run. That column is absolute, not
   container-relative, so an opener inside a list item at any column above three
   cannot be ended at its own indentation: an item whose content column is 2 accepts
   an opener at column 4, which no legal close line reaches. Only a line back within
   three columns of the margin ends it; until one arrives everything after the
   opener is fence body — fail-closed, deliberately.
5. **The state machine remains "nothing scores" on ambiguity.** The marker is
   tracked rather than toggled; mismatched markers, trailing text and out-of-range
   indents on a close line keep the fence open.

## Tier

**T2**, per the #240 triage: the opener decides what scores as a verdict, so this
is a gate-behaviour change and needs a PASS at the tip plus this ADR. It is not a
frozen path (ledger, verifier, gate engine, promotion rule), so owner approval
beyond the ADR review is not required — `review_gate.py` is CI review tooling, not
the frozen gate engine, the same analysis `0025-review-gate-tilde-fence.md` used.

## Alternatives

- **Require `indent <= 3` on the opener (a one-line clamp).** Rejected: the third
  measured row goes from `None` to `'PASS'`. It converts a fail-closed false red
  into the fail-open `#231` closed, which is a strictly worse trade.
- **Treat every four-space line as code, lists included.** Rejected: inside a list
  item four spaces is content, so `- item` followed by a four-space `~~~` would be
  read as prose and its quoted verdict would score — the same fail-open, one
  container over.
- **Delegate the question to a CommonMark library.** Rejected for this PR: the gate
  is a dependency-free script that runs from the base tree in CI, and adding a
  parser dependency to the approval path is a larger change than the defect.
- **Skip fence detection entirely and strip fences before scanning.** Rejected: a
  quoted PASS must not score regardless of how the fence is closed, and the
  existing close-side guarantees (`#140`, `#231`) depend on the state machine.
- **Unify this scanner with `close_record.py`.** Rejected: `#242` shows the close
  record has its own scanner (`visible_lines()`) with its own `FENCE_RE`; the two
  are separate implementations and this ADR changes one of them. Sharing a parser
  is a separate decision with its own blast radius.

## Consequences

- A top-level four-space `~~~`/```` ``` ```` block no longer hides the rest of the
  body. A verdict after it scores, which is what GitHub renders.
- The new file `.github/scripts/test_review_gate_indented_opener.py` pins the four
  measured rows, the code-block case that must stay `None`, and a nested-list case
  where the inner item's content column decides. It is a new file because the three
  existing `test_review_gate*.py` files are base-guarded by `test-integrity.sh`.
- No change to `VERDICT_LINE_RE`, `references_head()`, withdrawal handling,
  blockquote handling, `review-policy.json`, `review-gate.yml` or `ci.yml`.
- The close-record scanner (`close_record.py`) is unchanged; `#242` is its card.
- Fail-closed remains the default in every case the container model does not
  resolve: a fence that cannot close hides everything after it rather than scoring.

## Risk and rollback

- **Risk.** List tracking is where small parsers acquire bugs, and the failure is
  silent in both directions: a fence that never opens scores a quoted PASS, a fence
  that never closes hides a real one. The four card rows plus the nested case are
  the first tests; `gate-tests.sh` runs the base copies of the three existing gate
  test files against the head script, so a regression on the old cases fails CI
  rather than review.
- **Residual risk.** The opener/close asymmetry is the wider residual: an opener
  is allowed up to `content column + 3`, but a close is allowed only an absolute
  `indent <= 3`. Any list item whose content column is above 0 can therefore open a
  fence at a column no legal line can close — an item at content column 2 accepts
  an opener at column 4, two columns in, and everything after it stays hidden. The
  direction is fail-closed (the material never scores) and the close rule is
  unchanged; removing the asymmetry means changing the close rule, which is a
  separate decision. A second case: a list item interrupted by a lazy continuation
  line (a paragraph line outdented past the content column) pops the item, so its
  following four-space line is read as code at the margin and a margin `Verdict:`
  scores — the accepting direction, not fail-closed. GFM reaches the same `PASS`
  because the fence ends with its containing block: the answer agrees, the route
  differs. `test_review_gate_container_outdent.py` pins this and the control.
- **Rollback.** One function and one helper in one file, plus a new test file, an
  ADR and a changelog fragment. Reverting restores `dbcb344c` behaviour, including
  the false red, which is strictly safer than a false PASS. No schema, no data, no
  migration, no supersession of `#140`/`#231`.

## Reconsider when

- GitHub's rendering of an indented fence inside a list item diverges from this
  model (check with a real comment before extending the allowance).
- The gate starts reading verdicts from somewhere other than a Markdown comment
  body, where "container" may have no meaning.
- `#242` or another card makes the close-record scanner and this one share code;
  the container model then has to move with it.
