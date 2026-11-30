# 0027 — The delivery-record scanner reads an HTML block as raw HTML

- Status: accepted (T2; a PASS at the tip is the gate)
- Date: 2026-11-30
- Owner: HugoXK
- Issue: #234
- Numbering: `0026` is taken by `#232` (`#250`) and `0028` by `#240`, so this keeps
  `0027`, the number the card reserved.

## Context

`.github/scripts/close_record.py` decides which issues a merged pull request
closes. `visible_lines()` yields the lines GitHub renders as prose, `closing_issues()`
reads the closing keywords from them, `target_issues()` checks the result against
the API, and `main()` posts the four-line `Close:` record for each target.
`hold_unverified()` labels the cards the scanner reported whenever the fact source
cannot be read, so a phantom closer is not harmless even when the record is
filtered downstream: it tags an issue GitHub never closed.

The scanner stripped inline comments first and read the remainder as Markdown.
That order is wrong for a line that *opens* an HTML block. CommonMark's HTML block
type 2 starts at `<!--` (at most three spaces in) and runs to the line containing
`-->`; nothing in it is Markdown prose, so GitHub never reads a closer after a
same-line `-->`. The scanner did: `<!-- x --> Fixes #7` came back as `[7]`.

The card measured this table on `main` `4426c7b8`, and identically on the
pre-merge `#225` tip `136a89fb`, calling `closing_issues()` directly; this PR's
red half re-ran the same rows on `main` `7471571` with the same result:

| body | before | expected |
|---|---|---|
| `"<!-- x --> Fixes #7\n"` | `[7]` — **defect** | `[]` |
| `"  <!-- x --> Fixes #7\n"` | `[7]` — **defect** | `[]` |
| `"<!-->\nFixes #212\n"` | `[]` — **defect** (`#241`) | `[212]` |
| `"<!--->\nFixes #212\n"` | `[]` — **defect** (`#241`) | `[212]` |
| `"<!-- x -->\nFixes #7\n"` | `[7]` | `[7]` |
| `"<!-- x\nFixes #7\n"` | `[]` | `[]` |
| `"Fixes #7 <!-- x -->\n"` | `[7]` | `[7]` |
| fenced `<!-- x -->`, then `Fixes #7` | `[7]` | `[7]` |
| `"    <!-- x --> Fixes #7\n"` | `[]` | `[]` |

`#241`'s two rows are the same clause seen from the other side: `<!-->` and
`<!--->` already contain `-->` at the third and fourth character, so their block
ends on the opening line and the next line is prose again.

## Decision

1. **The HTML block is read before the comment is stripped.** A line whose first
   non-space character is `<!--`, with at most three spaces of indent, is raw HTML
   to the `-->`: it yields no prose at all, and a closer written after the
   terminator on that line is not a closer. The clause sits in `visible_lines()`
   ahead of the inline-comment loop, which is what the ordering bug was.
2. **Only an unterminated opener carries state.** If the opening line contains no
   `-->` the scanner enters `in_comment` exactly as before, so the rest of the body
   stays hidden until the terminator line, whose own remainder is dropped too.
3. **Three spaces are the bound, four are code.** `HTML_BLOCK_START_RE` allows
   `^ {0,3}<!--`, matching the fence and closing-run indent rules this file
   already follows; a four-space line is an indented code block, and the existing
   `INDENTED_CODE_RE` filter still keeps it from closing anything.
4. **Fences keep precedence.** The fence branch runs first, so `<!--` inside a
   fence stays literal and hides nothing — the regression `#225` review B4 fixed
   must not come back.
5. **Nothing else moves.** `readable_line()`, `closing_issues()`, `verified_targets()`,
   `hold_unreadable()` and `hold_unverified()`, `evaluate()` and `main()` are untouched,
   as is `.github/scripts/test_close_record.py` (base-guarded by
   `test-integrity.sh`; the new cases live in a new file, which `gate-tests.sh`
   copies into the gate run).

## Tier

**T2**: the scanner decides which cards receive a delivery record and which cards
get labelled when the fact source is unreadable, so this is gate behaviour. It is
not a frozen path — no ledger, verifier, gate engine or promotion rule is touched;
`.github/scripts/close_record.py` is CI delivery-record tooling, the same analysis
`0025` and `0028` used for `review_gate.py` — so a PASS at the tip plus this ADR is
sufficient and no owner approval beyond that review is required.

## Alternatives

- **Keep stripping first and patch the pattern.** Rejected: it special-cases one
  spelling of the HTML block while the rule is structural ("the whole line is raw
  HTML"), and it would still misread `<!-->`/`<!--->`.
- **Trust `github_closing_issues()` and drop the scanner.** Rejected: that oracle
  needs the API, and `hold_unverified()` deliberately keeps working when the call
  fails, which is why the offline reading has to be right on its own.
- **Add a Markdown library.** Rejected: the script runs from the base tree in CI
  with no third-party dependency, and adding one to the record path is a larger
  change than the clause.
- **Fold this into `#242`.** Rejected: `#242` is the fence *opener* indent, a
  different clause and a different card; the two touch the same function, so they
  land sequentially, not together.

## Consequences

- `<!-- x --> Fixes #7` no longer closes anything, which is what GitHub reports;
  `hold_unverified()` no longer labels a card GitHub never closed.
- `<!-->` and `<!--->` now expose the following line, so a closer after them
  counts. Nothing on those lines followed the terminator, so no other value moves.
- The nine measured rows are pinned in
  `.github/scripts/test_close_record_html_block.py`, including the unterminated
  control and the fence case.
- Residual divergence, unchanged and out of scope here: a line whose `<!--` sits
  after a list marker or a blockquote marker is not treated as an HTML block,
  because the clause models the document margin only. That is the container
  question `0028` answers for `review_gate.py`, and sharing one model between the
  two scanners is a separate decision.

## Risk and rollback

- **Risk.** The failure direction of a wrong reading here is silent in both ways:
  a phantom closer labels a card, a missed one writes no record. The mitigation is
  that both readings are pinned by tests and that the GitHub oracle still filters
  the scan in `verified_targets()` before any record is written.
- **Rollback.** One regex constant, one `if` in `visible_lines()` and its
  docstring, plus the new test file, this ADR and the changelog fragment. Reverting
  restores the `4426c7b8` reading; the new test file goes red, which is the
  intended signal. No schema, no data, no migration.

## Reconsider when

- `#242` changes the fence branch of the same function; re-read the ordering then.
- The close-record scanner and `review_gate.py` start sharing a parser, at which
  point the container model from `0028` replaces the margin-only clause.
- GitHub's rendering of an HTML block that closes mid-line diverges from this
  reading (check against a real pull request body before extending it).
