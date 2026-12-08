# Expert panel protocol

- Status: protocol and kit. `latent eval panel export` and
  `latent eval panel score` ship; no expert panel has been run, so no agreement
  number is reported in this repository. The v0.3 exit criterion ("experts
  agree") is still external work.
- Decision record: [ADR 0058](../decisions/0058-expert-panel-protocol.md).
- Related: `latent eval replay --cases <dir>` (the suite runner),
  `latent eval panel export|score` (this protocol's packager and scorer) and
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

### The kit

`latent eval panel export --suite <dir> --out <dir> [--seed <n>] [--run-id <id>]`
writes three files and nothing else:

| File | What it is |
|---|---|
| `run.json` | the run record: `run_id`, seed, suite, `generated_at`, the presented order and the illustrative exclusions |
| `cards.jsonl` | one JSON card per eligible case, in the presented order |
| `cards.md` | the same cards as a one-page-per-case sheet a reviewer can print |

The exporter shuffles with the recorded seed before the first card is shown, so
the order cannot be chosen after the fact. It refuses to overwrite an existing
`run.json` unless `--force` is passed: a rerun is a new run, not an edit.

`latent eval panel score --run <run.json> --scores <sheet.jsonl>` validates the
sheet against §5 and prints the agreement, the Wilson interval, the disagreement
list and the unscored cases. It refuses a duplicate `(case, reviewer)` line, a
decision that does not follow from the level, a level 1/2/4/5 line without a
rationale, a missing COI line and a case that is not in the run. A low agreement
still exits 0: the report is a measurement, not a gate.

Candidate statements come from `expected_candidates[].statement`; that is what a
reviewer scores. The hidden `seed_title`, `outcome`, `gate_labels`, `collisions`,
author, URL and filename are never written to a card or to `run.json`.

### Where the twenty cases come from

Sixteen of the twenty are built from registry **part** records, not team
projects. Each was read through `api.registry.igem.org/v1/parts` and cites the
human-readable page on `registry.igem.org/part/<slug>` in `metadata.url`, with
`source_grade: "registry"`. The hidden seed is the record's own title;
`temporal_cutoff` is that season's boundary (`2009-12-31` for the 2009 case),
not the record's creation date.

Three fields are easy to misread, so: `owner` is `dev-lead`, the seat that
authored the case — the registry appears in `url` and `source_grade`, not in
`owner`. `license` is `null` because the registry publishes no per-part licence.
`village` is `"unstated"` because a part record names no village. And
`outcome.notes` is one byte-identical paragraph across the sixteen: it says the
case was built from the record named in `metadata.url`, that the fragment
paraphrases the record's subject and authors the incompleteness, and that no
panel judged it — it does not name a sentence. The per-case sentence is in
`fragment.content` (for example *"A device for arsenic in water: the registry
files the device in 2009, not its readout."*), and it is authored.

What that bounds: a part is a documented device with a date, a role and a usage
count, and no iGEM judge ever scored it. Agreement on these sixteen therefore
measures whether two reviewers reconstruct the same hypothesis from the same
documented device. It does not measure whether a panel would have agreed with a
jamboree result; that claim needs team pages, which the registry does not serve
and this host could not read. The case notes record the difference instead of
rewriting it.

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
   question the panel could not settle, so the next round can narrow it: it
   carries `final: "stop"`, `unresolved_reason` (`never_arbitrated` when no third
   review exists yet, `third_disagreed` when all three differ) and
   `open_question`. The two reasons are different facts and are never merged into
   one record.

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

The panel number is printed by
`latent eval panel score --run <run.json> --scores <sheet.jsonl> --format md`.
It reads the sheet from §5, keeps every arbitrated case in the denominator and
lists each disagreement with both levels and rationales. The same command with
`--json` emits the object a script can archive.

`latent eval report --suite data/replay/fixtures/valid --format md` is a different
number: it reads the same loader as `latent eval replay --cases <dir>` and
computes `passed / cases` over the suite runner's named misses (reconstruction
versus the case's expected candidate). It is the machine self-score, not two
humans' decisions. It exits 0 even when cases disagree: a report is a measurement,
not a gate.

## 7. Reproducibility checklist

Anyone can re-run the panel and check a reported number:

- [ ] the run record exists and its seed reproduces the presented order;
- [ ] every case in the run has two first-pass lines and, if listed as a
      disagreement, an arbitration line;
- [ ] no sheet line cites `outcome`, `seed_title` or a fixture file;
- [ ] `matching / scored` recomputes the reported agreement;
- [ ] the Wilson interval recomputes from the same two numbers;
- [ ] `latent eval panel score` reports the same agreement and the same interval;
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
