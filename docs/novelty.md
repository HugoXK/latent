# Novelty

- Status: implemented (local)
- Date: 2026-11-26
- Owner: HugoXK

Novelty is a **structured comparison**, not an embedding similarity. The package
[`packages/novelty`](../packages/novelty/src/index.ts) turns a candidate and a
prior-art graph into a collision report the brief can carry.

## The graph

- Nodes: `project`, `part`, `mechanism`, `host`, `readout`, `substrate`,
  `evidence`, `idea`.
- Edges: `uses`, `improves`, `collides_with`, `requires`, `blast`.
- A project node carries its mechanism, interface, host, readout, substrate and
  an optional sequence hash.

The graph is a typed store, not a vector index. It is built from the corpus in
#39 and can be exported for audit.

## The canonical tuple

Every candidate and prior project is reduced to:

```
(mechanism, interface, host, readout, substrate)
```

Normalization lowercases, collapses punctuation and maps known aliases (for
example `ArsR` → `arsenic-responsive-repressor`) so the comparison is stable.
The canonical tuple is the unit of a collision, not a free-text description.

**A field is `unknown` unless both sides state it.** An omitted `host` is not a
shared host, and two absences are not a shared interface: unknown axes never
count as equal and never contribute to a blocking verdict (ADR
[0047](decisions/0047-collision-semantics.md)). `substrate` is the one optional
axis: absent on both sides means "not applicable", and stating it on one side
never weakens a verdict — it only adds a clause to the hit's `note`, so a more
specific candidate is not a less blocked one.

## Collision kinds

| Kind | Meaning | Severity |
|---|---|---|
| `mechanism` | the mechanism **and** interface collide | high: block |
| `interface` | the mechanism collides, but the host/readout/sample differs | medium: argue interface novelty |
| `sequence` | the sequence hash matches a prior part, or a high-confidence BLAST hit aligns to one | high: treat as the same part |

A mechanism collision alone is not a kill. A mechanism **and** interface
collision is. This is the rule the iGEM vertical already states in
[`vertical-igem.md`](vertical-igem.md).

Each hit says both facts: `matched` (a prior carries the same mechanism) and
`blocks` (this hit alone makes the report `blocked`). A hit blocks only when the
mechanism and every core axis (`interface`, `host`, `readout`) are stated on both
sides and equal; `substrate` is never part of that test. A `sequence` hit is
`matched: false` because no mechanism was compared — `matched_axes: ["sequence"]`
and `blocks` say what it does mean. Every hit
carries `evidence: {prior_id, snapshot_hash?, span?}`; a hit with neither a
snapshot hash nor a span is `unverified: true`, not silently trusted.

Every typed node kind is compared, not only `project`: a `mechanism` node
collides on the mechanism, `host`/`readout`/`substrate` nodes on their axis, and
a `part` node on its sequence hash. The `blast` edge records that a candidate
part aligns to a prior part.

## Brief

`toBriefCollisions(report)` maps the hits to the optional `collisions` field in
the `Brief`. `renderCollisionMarkdown(report)` produces the section for the
Markdown brief:

- verdict (`novel`, `interface`, `blocked`);
- the novelty argument;
- every hit with its prior and severity.

## Limitations

- The BLAST adapter (#37) is injected, not run here: `collisionReport` consumes
  `SequenceHit[]`, and the CLI reads a tabular fixture (`--blast`). No live
  BLAST service is started.
- The graph only knows what was ingested. A `novel` verdict means "not in the
  indexed corpus", not "not in the world".
- The canonical family map is deliberately small and explicit; add an alias with
  a test, not a fuzzy heuristic.

## CLI

```
latent novelty check <candidate.json> [--prior <file>] [--blast <tabular>] [--format md|json]
```

The candidate must state `mechanism`, `interface`, `host` and `readout`
(`--json` refusal: `INVALID_CANDIDATE` with `details.issues`); `--prior` takes a
JSON array of prior-art entries that each need only `id` and `label` — every
tuple field (`mechanism`, `interface`, `host`, `readout`, `substrate`) is
optional and, when present, must be a non-empty string, which is how the
incomplete priors above are expressible (`INVALID_PRIOR` otherwise);
`--blast` takes BLAST tabular output. Sequences are compared on letters only
(upper case, whitespace removed). The report leaves `--json` unwrapped by
default and is printed as Markdown with `--format md`.
