# Expert panel protocol

- Status: protocol only. No expert panel has been run; no agreement number is
  reported in this repository. The v0.3 exit criterion ("experts agree") is
  measured by this document, not by anything the harness invents.
- Decision record: [ADR 0058](../decisions/0058-expert-panel-protocol.md).
- Related: `latent eval replay --cases <dir>` (the suite runner) and
  `data/replay/fixtures/valid/` (the cases).

## Why a written protocol

`#192` exists because the repository could replay four illustrative cases but
could not produce expert agreement: the exit criterion was self-scoring. A
protocol that anyone can re-run is the smallest thing that turns "the experts
agreed" into a claim with a trace. The panel itself is external work, recorded
here as `Not run:` until a human schedules it.

## 1. What the panel sees

The panel scores **reconstructed cases**, never the fixture file. For each case
the packager emits a one-page card containing only:

| Field | Source |
|---|---|
| `case_id` | `metadata.id` of the replay case |
| `statement` | the fragment content, de-identified |
| `constraints` | the constraint state as a value list (no provenance, no confidence) |
| `candidates` | every `expected_candidates[].statement`, shuffled |

The packager **must not** include `gate_labels`, `collisions`, `outcome`, the
`seed_title`, elapsed timings, or the author of the case. A reviewer who has seen
the fixture file is not eligible for that case, and the packager records the
exclusion. Fixtures with `metadata.illustrative: true` are excluded from the
panel: an illustrative case has no historical outcome, so agreement on it says
nothing about calibration.

## 2. Panel composition

- Two reviewers per case, at least one outside the project.
- A third reviewer is drawn for arbitration (§4) from a pool listed before
  scoring starts.
- Each reviewer signs a conflict-of-interest line: prior involvement with the
  case's project, or none.
- Reviewers are not told the other reviewer's identity or score until the
  arbitration step, and never before both scores are filed.

## 3. Order, rubric and scoring

**Order.** Cases are presented in a seed-shuffled order. The seed and the order
are written into the run record *before* the first card is shown, so the order
cannot be chosen after the fact.

**Rubric (five levels).** A reviewer answers one question per case — *would you
advance this candidate on the evidence shown?* — and then picks the level:

| Level | Label | Anchor |
|---|---|---|
| 1 | reject | the evidence contradicts the candidate, or the gate it needs is not reachable with the stated constraints |
| 2 | weak | plausible, but a required gate has no source and no cheap test |
| 3 | plausible | every gate that decides the case has a source or a cheap test; a reviewer would spend a week on it |
| 4 | strong | the case is worth a season of work, with a named first experiment |
| 5 | fund | the reviewer would fund it over the alternatives they saw this round |

Levels 4 and 5 require a sentence naming the first experiment; levels 1 and 2
require a sentence naming the missing evidence. A level without its sentence is
not a score and is returned to the reviewer.

**Decision.** `advance` for levels 3–5, `stop` for levels 1–2. The binary decision
is what agreement is measured on; the level is kept for the disagreement list.

**Independence.** Reviewers work alone, on paper or in the JSONL sheet in §5, and
do not discuss a case before both scores are filed.

## 4. Disagreement and arbitration

A case is a **disagreement** when the two binary decisions differ, or when the
levels differ by two or more even if the decision matches. A disagreement is
never averaged away: it is listed with both levels, both rationales, and the
arbitration outcome.

Arbitration, in this order:

1. A third reviewer scores the case blind, seeing neither prior score nor the
   prior rationales.
2. If the third score agrees with one of the first two, the case's final decision
   is that decision and the record notes `resolved_by: third_reviewer`.
3. If all three differ, the case is recorded as `unresolved` and the final
   decision is `stop` — an unresolved case does not advance. The record names the
   question the panel could not settle, so the next round can narrow it.

## 5. Record format

One JSON object per line, one line per (case, reviewer) pair:

```json
{"run_id":"panel-2026-01","case_id":"replay_igem-001","reviewer":"r1","level":3,"decision":"advance","rationale":"readout gate has a plate-reader source","coi":"none","scored_at":"2026-01-05T10:00:00Z"}
```

Arbitration lines carry `"role":"third"` and the same fields. The run record
(`run_id`, shuffle seed, case list, eligible reviewers, exclusions) is a separate
JSON file committed next to the sheet. Nothing in the sheet is derived from the
fixture's `outcome`; a sheet that cites `outcome` or `seed_title` is void.

## 6. Agreement and its interval

Agreement is the share of cases whose two first-pass binary decisions match, over
the cases where both reviewers scored:

```
agreement = matching / scored
```

The report prints a Wilson 95 % interval around that share
(`wilsonInterval` in `@latent/core`), because 20 cases is a small sample and a
bare percentage invites over-reading. Cases that reached arbitration stay in the
denominator: dropping the hard ones is how a panel reports agreement it did not
have.

The machine-readable agreement report (`latent eval report`) is **not shipped**;
it is the remaining half of `#192`. Until it exists, agreement is computed from
the sheet by the checklist in §7.

## 7. Reproducibility checklist

Anyone can re-run the panel and check a reported number:

- [ ] the run record exists and its seed reproduces the presented order;
- [ ] every case in the run has two first-pass lines and, if listed as a
      disagreement, an arbitration line;
- [ ] no sheet line cites `outcome`, `seed_title` or a fixture file;
- [ ] `matching / scored` recomputes the reported agreement;
- [ ] the Wilson interval recomputes from the same two numbers;
- [ ] the disagreement list names both rationales.

## 8. Blank score sheet

```text
run_id: ____________________   seed: ____________________
reviewer: __________________   date: ____________________
coi: none / describe: ____________________________________

| order | case_id | level 1–5 | decision advance/stop | rationale (one sentence) |
|-------|---------|-----------|-----------------------|--------------------------|
|   1   |         |           |                       |                          |
|   2   |         |           |                       |                          |
|   3   |         |           |                       |                          |
```

## Not run

The panel, the interviews and any real agreement rate are external work. This
document is the protocol they will follow; it reports no number of its own.
