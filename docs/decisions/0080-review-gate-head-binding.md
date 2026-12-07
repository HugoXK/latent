# 0080 — Both PASS channels bind to the head through one prose parser

- Status: accepted
- Date: 2026-12-07
- Decision owner: Latent Product (`#481`), implemented by Latent Dev 2
- Context issue: #481 (background: #429, #452, #465)
- Frozen path: the gate engine, `.github/scripts/review_gate.py` — T2

## Context

`review_gate.py` read the two review channels with different parsers, and each
missed half of the same rule.

- The `COMMENTED` channel called `parse_verdict` and used the result directly. It
  never asked whether the body named the head, so a comment whose whole body was
  `Verdict: PASS` scored a PASS at every head.
- The `APPROVED` channel took its sha from `approval_sha`, which ran
  `APPROVAL_SHA_RE.search` over the whole body. That regex ignores fences and
  blockquotes even though `parse_verdict` does not, so a pass pasted inside a code
  fence reached the gate as evidence for the tip.

A review object's `commit_id` cannot repair either case: GitHub moves it to the
new head when the branch moves (#429).

## Decision

A verdict is read from exactly one place: the first unquoted, unfenced prose line
that starts with `Verdict:` or `## Review —`, with the withdrawal rule unchanged.
`parse_verdict` and `approval_sha` both consume that record set.

1. **Channel 2 (`COMMENTED`)** binds a PASS to the sha its verdict line names.
   When `approval_sha` finds one, that sha must name the head; a prose mention of
   the head elsewhere cannot make `Verdict: PASS at <stale>` current. A PASS that
   names no sha falls back to `references_head`, which walks `prose_lines`, the
   same machinery `parse_verdict` and `approval_sha` use, and accepts the head or
   its seven-character prefix only on a prose line. A sha inside a fence, a
   blockquote, an indented block or an inline code span is quoted or example
   content, so a bare `Verdict: PASS` above one names no head; a pass with no sha,
   or one naming an older tree, is not a verdict at this head either.
2. **`approval_sha`** reads the sha from the verdict line, never from a whole-body
   regex. A `Verdict: PASS at <head>` inside a fence or a blockquote therefore
   yields no sha, and channel 1 refuses the review.
3. A heading-only `## Review — PASS` followed by `Verdict: PASS at <sha>` still
   resolves to that sha, because the parser takes the first prose PASS line that
   carries one; the two-line form is already in use.

## Numbering

`main` stops at `0076`. `0077` is reserved by `#510`; `0078` and `0079` are also
reserved ahead of this record, and this decision takes `0080`. The gap is
intentional, not a collision.

## Consequences

- Every refused fixture in `.github/scripts/test_review_gate_head_binding.py`
  fails on the unfixed tip and passes after the change: no-sha `COMMENTED`,
  old-sha `COMMENTED`/`APPROVED`, a stale verdict sha with the head mentioned
  elsewhere on `COMMENTED`, a fenced, quoted or inline-code head with a bare
  prose `Verdict: PASS` on `COMMENTED`, and a fenced `APPROVED` pass at the head.
- `docs/review.md` states the rule under "Channel 2 and `approval_sha`".
- No change to the reviewer allowlist, `review-policy.json`, or the block
  retirement rule in ADR 0074.
