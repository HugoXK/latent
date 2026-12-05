# Decision records

One file per decision, numbered `NNNN-<slug>.md`, next free number.

## Claiming a number

A number is claimed by **pushing the file** — `docs/decisions/NNNN-<slug>.md` on a
branch, or a pull request that carries it. A comment, a DM or a dispatch is not a
claim, however specific it sounds: nothing is held until the file exists in the
repository, so a number "reserved" in conversation is still free to whoever pushes
it first. If two open pull requests carry the same `NNNN`, the one that merges
first keeps it and the other renames with `git mv` before it merges — `#406` is
the worked example: it pushed `0050`, `#404` merged `0050` first at 22:39:11Z, and
`#406` renamed to `0051` and re-pushed. A rename is a commit, so a verdict at the
previous tip does not survive it; renumber before the review, not after.

The next number is the highest `NNNN` on `main` plus one. One command gives it,
because the numbers on a branch, in a comment or in a closed pull request are not
evidence of what is taken:

```sh
gh api "repos/HugoXK/latent/contents/docs/decisions?ref=main" --jq '.[].name' | grep -E '^[0-9]{4}-' | sort | tail -1
```

## Template

```markdown
# NNNN — <decision>

- Status: proposed | accepted | superseded by NNNN
- Date: YYYY-MM-DD
- Decision owner: <who decides, and on whose authority>
- Context issue: #N

## Context

What happened, and what is missing if we do nothing.

## Decision

What we decided, stated so a later change can argue against it.

## Alternatives

What else we considered and why we rejected it.

## Consequences

What this decision makes harder or impossible, and how to roll it back. Every ADR
in this repository carries it, so a template without it produced pages that fail
our own checklist.

## Risk and rollback

What the change can break, and the exact way back.

## Reconsider when

The trigger that reopens this — dates, counts, or a named event.
```

## Evidence rule

Any claim that one or more reviews reproduced, confirmed or independently found X
must name the reviews it rests on (PR number + verdict timestamp + head SHA), or
the claim is removed. "Review found…" without a citation is not evidence. The
same rule is stated in `docs/code-standards.md`.
