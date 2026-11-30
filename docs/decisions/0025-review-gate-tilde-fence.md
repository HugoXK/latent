# 0025 — The review gate reads tilde fences the way GitHub renders them

- Status: accepted (T2; review at the tip is the gate)
- Date: 2026-11-30
- Owner: HugoXK
- Issue: #140

## Context

`parse_verdict()` decided "am I inside a fenced block?" from backticks only:

```python
if stripped.startswith("```"):
    in_fence = not in_fence
```

A `~~~` block is valid CommonMark and GitHub renders it as a fenced block, but the
scanner read it as prose. A review that quotes an old verdict inside `~~~`
therefore scored: the quote was read as if the reviewer had just written it. This
is the same class of hole the blockquote and withdrawal cases close — a
withdrawal comment that quotes the thing it retracts can move the gate on its own
— and it was live on `main@cc3d4265`: tilde plain, language-tagged,
list-indented, unclosed and blockquote-adjacent all scored `PASS` in the probe on
#140.

## Decision

1. **A fence is a marker run, not a backtick.** The scanner matches a run of
   three or more backticks **or** three or more tildes at the start of a
   (stripped) line. A fence is closed by a run of the same character, at least as
   long as the one that opened it; any other marker run inside a fence is
   content. CommonMark's both fence characters, and the run length rule is the
   one that keeps ```` ``` ```` from being closed by a shorter ```` `` ````.
   A closing line holds the run and optional spaces and nothing else: `~~~~ text`
   is a paragraph *inside* the fence, not a close (the `#231` finding in
   `7268662122`). Without that rule a doc snippet rendered as a code block can
   lift the fence and expose the verdict under it.
2. **The rules are CommonMark's, and the direction is fail-closed.** A fence is
   lowered only on a line CommonMark itself would close it on: same character, at
   least the opening run, at most three spaces of indent, nothing but spaces after
   the run. Every other fence-looking line is content — a `~~~` line inside a
   ``` fence, `~~~~ text`, and a four-space- or tab-indented run all leave the
   fence open. It is therefore *not* true that a line which looks like a fence can
   only hide material: a four-space-indented `~~~` is content, and reading it as a
   close would reveal the quoted PASS underneath it (`#231` review, `6106951569`).
   Where the two readings differ the scanner takes the one where nothing scores.
3. **What else now counts as quoted.** Every `~~~` block — language-tagged,
   indented under a list item, unclosed, or adjacent to a blockquote — is
   content, not a statement. A fence that is never closed hides the rest of the
   body, which is how GitHub renders it.
4. **Scope.** Who may approve, the required check name, the base-ref policy read
   and the reviewer identity are untouched. `parse_verdict()` is the only
   function changed; `close_record.py` consumes it, so the delivery record
   inherits the same reading. The backtick behaviour is pinned by
   `test_review_gate_fence.py`, which stays byte-identical; the tilde cases live
   in the new `test_review_gate_fence_tilde.py`.

## Tier

**T2**, per the triage ruling on #140 (`#140` comment `7267177877`): the parser
decides what scores as a verdict, so this is a gate-behaviour change and needs a
PASS at the tip plus this ADR. Requirement of the code-standards rule on ADR
statements: it is not a frozen path (ledger, verifier, gate engine, promotion
rule) — no `ledger.ts`, `verifier.ts`, `gates.ts` or promotion file is touched,
and `review_gate.py` is CI review tooling — so owner approval beyond the ADR
review is not required.

## Consequences

- A quoted PASS in a tilde fence no longer scores; the seven backtick pins keep
  passing unchanged.
- A mixed-marker body (a ``` fence containing `~~~`) fails closed: the fence is
  held open until a backtick run closes it.
- A closing candidate with trailing text (`~~~~ text`, ```` ```` text ````) does
  not close. An opening line may carry an info string — CommonMark allows it only
  there — so the asymmetry is deliberate and in the fail-closed direction.
- A closing candidate indented four spaces or with a tab does not close either: it
  is content for CommonMark, and treating it as a close would expose the verdict
  under it. Three spaces still close, pinned by
  `test_a_three_space_indented_close_still_closes`.
- The scanner remains a line scanner, not a Markdown renderer. A fence inside an
  HTML comment, or an indented code block without a marker, is out of scope —
  `#227` and the close-record tests pin the comment case for issue parsing, not
  for verdicts.
