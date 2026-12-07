# 0029 — A close-record fence opens and closes from its container's content column

- Status: accepted (T2; a PASS at the tip is the gate)
- Date: 2026-11-30
- Owner: HugoXK
- Issue: #242
- Numbering: `0027` is `#234`'s HTML-block rule and `0028` is `#240`'s opener rule for
  `review_gate.py`; both are on `main`, so this decision takes the next free number.

## Context

`#225` bounded the *closing* run of a fence in `visible_lines()`: a close line may be
indented at most three spaces after `expandtabs(4)`, so a four-space or tab-indented
marker is content and leaves the fence open (`#231`'s indent finding). The *opening*
side was left alone — the opener branch accepted any `FENCE_RE` match, whatever its
indent.

At the document margin that opens a fence no legal line can close: a four-space line
is an indented code block, so GitHub renders the later prose as prose, but the
scanner swallows it. Measured on this pull request's base, `main` `139ac8770e30`, with
`close_record.py` at blob `c5a0fc36` (the `#234` merge; `visible_lines()` unchanged by
`#261`, which also landed on `main` after that measurement), calling
`closing_issues()` directly:

| body | before this decision | expected |
|---|---|---|
| ``"    ```\nFixes #212\n"`` | `[]` — **defect** | `[212]` |
| ``"\t```\nFixes #212\n"`` | `[]` — **defect** | `[212]` |
| ``"    ~~~\nFixes #212\n"`` | `[]` — **defect** | `[212]` |
| ``"\t~~~\nFixes #212\n"`` | `[]` — **defect** | `[212]` |
| ``"- demo:\n\n    ```\n  Fixes #5002\n    ```\n"`` (list control) | `[]` | `[]` |
| ``"1.  demo:\n\n    ~~~\n    body\n    ~~~\n\nFixes #212\n"`` (list close) | `[]` — **defect** | `[212]` |
| ``"   ```\nFixes #999\n   ```\nFixes #212\n"`` (three spaces) | `[212]` | `[212]` |

The failure direction is fail-closed: `hold_unreadable()` fails the run and labels the
card `record-pending`, so nobody gets a fabricated delivery record — the cost is a red
run and a card held after GitHub already closed it.

The last row before the control is why this is not a one-line clamp. Four spaces mean
opposite things in two containers: at the margin they are an indented code block,
inside a list item they are the item's ordinary content. Clamping the opener to an
absolute `indent <= 3` turns the list control red — measured, not argued: with that
clamp only, the control
`"- demo:\n\n    ```\n  Fixes #5002\n    ```\n"` returns `[5002]`, because the fence
stops opening and the body line at the content column leaks out as prose.

## Decision

1. **The container is the innermost open list item, or the document margin.**
   `visible_lines()` keeps a stack of the content columns of the list items still
   open. A non-blank line outdented past an item's content column ends that item; a
   list marker pushes its content column, measured as the marker's indent plus the
   marker plus the spaces after it. Blank lines end neither an item nor a fence.
2. **A fence opens only within three columns of its container.** At the margin that
   is the familiar `indent <= 3`; inside a list item it is
   `indent <= content column + 3`, the same three-space allowance one container in.
   A deeper line stays prose, so `closing_issues()` reads the real closer after it.
3. **The opening column travels with the open fence, and bounds the close.** The
   fence state becomes `(character, run length, content column)`. Without it the
   close stays absolute and any list-item fence above three columns can never be
   closed: everything after it — including a real `Fixes #N` further down the body —
   is fence body. That is the same swallow this decision removes, one container over.
4. **The same model as `0028`, implemented separately.** `review_gate.py`'s
   `parse_verdict()` and this scanner keep two list trackers on purpose. The two
   scripts fail in opposite directions — a false PASS admits a merge, a false close
   writes an invented record — so a shared parser would couple two safety properties
   and let a fix aimed at one silently change the other (`0028`'s rejected
   alternative). They also differ on purpose at the close: `review_gate.py` keeps an
   absolute `indent <= 3` close, this scanner closes relative to the opening column,
   because swallowing the rest of a pull request body costs a delivered card here.
5. **The HTML-block rules are untouched.** `HTML_BLOCK_START_RE` keeps its absolute
   `^ {0,3}<!--` from `#234`; a comment opener inside a list item is out of scope for
   this card and is recorded under Reconsider when.

## Tier

**T2**, per the `#242` dispatch: the diff changes which lines count as prose for the
delivery-record automation, so it is a gate-behaviour change and needs a PASS at the
tip plus this ADR. It is not a frozen path (ledger, verifier, gate engine, promotion
rule), so owner approval beyond the ADR review is not required — the same analysis
`0025-review-gate-tilde-fence.md` used for `review_gate.py`.

## Alternatives

- **Clamp the opener to an absolute `indent <= 3` (one line).** Rejected and measured:
  it fixes the four margin rows and breaks the list control, which returns `[5002]`
  instead of `[]`. It trades a fail-closed false red for a fabricated close.
- **Leave the opener unbounded and widen the close instead.** Rejected: the four
  margin rows are the card, and a wider close would accept `    ~~~` as a closer,
  reopening `#231`.
- **Only bound the opener, leave the close absolute (the `0028` residual).** Rejected:
  a list-item fence would then be unclosable, which is precisely the swallow this
  card removes, moved one container in.
- **Delegate to a CommonMark parser.** Rejected for this PR: the close-record scanner
  runs dependency-free from the base tree in CI, and a parser dependency in the
  delivery-record path is a larger change than the defect; it also cannot be shared
  with the gate for the reason in Decision 4.
- **Unify the two scanners now.** Rejected: separate decisions, separate review
  surfaces; `#240`'s ADR explicitly keeps them apart.

## Consequences

- A top-level four-space or tab-indented `~~~`/```` ``` ```` no longer hides the rest
  of a pull request body, and a list-item fence opens and closes at its item's column
  instead of swallowing everything after it.
- `.github/scripts/test_close_record_fence_indent.py` pins the four margin rows, the
  unindented-closer variant, two list controls, a nested list and the outdent case. It
  is a new file because `test_close_record.py` is the base-guarded contract baseline
  `test-integrity.sh` compares against.
- `readable_line()`, `target_issues()`, `evaluate()`, `main()` and the `#234`
  HTML-block branch are unchanged. No schema, store, runtime, migration or workflow
  change; `review_gate.py` is untouched (`#240`).
- Behaviour on a body this tracker gets wrong stays fail-closed: a fence that opens
  where GitHub shows code hides a closer (a missing record, held), never the reverse.

## Risk and rollback

- **Risk.** List tracking is where small parsers acquire bugs, in both directions: a
  fence that stops opening leaks fence body as prose and can invent a close, a fence
  that stops closing hides a real one. The card's four rows, the two list controls,
  the nested case and the outdent case are the first tests; `gate-tests.sh` runs the
  base copies of `test_close_record*.py` against the head script, so a regression on
  the existing 53 cases fails CI rather than review.
- **Residual risk.** The tracker reads one kind of container (list items), not
  blockquotes, tables or lazy continuation lines. A fence inside a blockquote is still
  governed by the margin rules; a list item interrupted by a lazy continuation line
  can keep its column alive one line too long. Both directions are fail-closed at the
  margin, and neither changes which lines at the margin count.
- **Rollback.** One function in one file plus a new test file, this ADR and a
  changelog fragment. Reverting restores `139ac877` behaviour, including the false
  red, which is strictly safer than a fabricated record.

## Reconsider when

- A real pull request body shows this tracker and `review_gate.py`'s disagreeing about
  the same container, so that a card is held or a record is written on a difference
  nobody can explain.
- `close_record.py` needs a second container kind (blockquote, table, lazy
  continuation) to stop a held card — that is a new decision, not a patch to this one.
- The HTML-block opener (`#234`) is found to need the same container treatment; this
  ADR deliberately leaves it at the margin.

## Amendment

- Date: 2026-12-01
- Issue: #270
- What: Decision 1 is applied inside the fence as well. When a non-blank line is
  outdented past the content column of the list item that holds an open fence, the
  item ends and the fence ends with it; that line is then read as prose in the
  enclosing context. No item marker is read while a fence is open, because fenced
  content is literal. A fence at the document margin has no item, so no outdent can
  end it; only its closing run or the end of the body does.
- Why: `visible_lines()` ended the fence branch in `continue`, so the container
  maintenance below it never ran once a fence was open. The item therefore never
  ended, the fence never ended with it, and a closing keyword written at the margin
  after an unclosed list-item fence was swallowed as code. Measured on the base of
  this amendment (`main` `a6745e6f`), `closing_issues()` returned `[]` for both
  bodies the amendment fixes, while GitHub's GFM renders both closing keywords as
  prose and closes the cards:

  | body | before | after | GFM |
  |---|---|---|---|
  | ``"- outer\n\n    ```\nFixes #5002\n```\n"`` | `[]` — **defect** | `[5002]` | prose |
  | ``"- outer\n  - inner\n\n      ~~~\n  Fixes #5002\n      ~~~\n"`` | `[]` — **defect** | `[5002]` | prose |
  | ``"- demo:\n\n    ```\n  Fixes #5002\n    ```\n"`` (control) | `[]` | `[]` | code |
  | ``"```\n- Fixes #5002\n```\n"`` (margin control) | `[]` | `[]` | code |

  The failure direction stays fail-closed: the old behaviour turned a real close
  into a red run and a `record-pending` card, never into a fabricated record. The
  risk of this amendment is the other direction — an over-eager outdent would read
  fence body as prose and invent a close — which is why the two controls above are
  pinned: a body line at the item's content column keeps the fence, and a fence at
  the margin is never ended by a list-shaped line inside it.
- Exception: correcting this changes one existing assertion,
  `test_a_nested_item_bounds_the_fence_by_its_own_column` in
  `.github/scripts/test_close_record_fence_indent.py:74-84`, which pinned `[]` —
  the parser's swallow, not GFM. `test-integrity.sh` fails any pull request that
  edits a base gate test, and that guard must not be relaxed in general. So the
  correction is registered in `.github/agent/test-corrections.txt`, and
  `test-integrity.sh` honours a registered path only when all of these hold: the
  named record is an ADR under `docs/decisions/` that exists at the head and cites
  `#270`; that ADR names the corrected file; the file is not a test of the guard
  (`test_gate_*`, `test_test_integrity*`, `test_integrity*`), because that recursion
  cannot audit itself; and the head keeps at least the base's `def test_` and
  `assert` counts, so a correction changes an expected value and never removes a
  method or empties a test. A deletion is never a correction. Every other shape
  fails: an unregistered edit, a changelog fragment or a note in place of an ADR, a
  missing ADR, one that does not cite the issue, one that never names the test, a
  registration without an issue number, the guard's own tests, and a head that
  shrinks. `test_test_integrity_corrections.py` pins those cases, including the
  probe the earlier conditions let through — a registration pointing at
  `changelog.d/270.changed.md`, which carries `#270` but is not a decision.
- Residual risk: the registration is written by the very pull request it
  authorises. Nothing in `test-integrity.sh` requires an independent approver, so
  this channel is not a proof that the gate cannot be weakened; it is a requirement
  that any weakening be declared here, cited to an issue, and specific to one file.
  The only independent controls are the T2 review and this ADR — a line in
  `test-corrections.txt` declares a weakening, it does not clear one, and no future
  reader should treat it as approval on its own.
