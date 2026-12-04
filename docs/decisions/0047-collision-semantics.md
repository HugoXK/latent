# 0047 — Collision semantics: unknown is not equality

- **Status:** accepted for #177
- **Date:** 2026-12-04
- **Risk tier:** T2 (no schema, ledger, verifier, gate-engine or promotion change)

## Context

`packages/novelty` compared a candidate mechanism with prior-art projects by
canonicalising both tuples and testing string equality. A missing field became
`""` through that path, so two absences compared equal: a prior that never
stated a `host` looked like it shared the candidate's host, and a candidate that
stated nothing beyond the four required fields could be **blocked** by a prior
that also stated nothing. The same flattening hid real differences, and only
`project` nodes were ever compared — `part`, `mechanism`, `host`, `readout` and
`substrate` nodes were inert. `sequence_collisions` could only be reached
through a hand-written `sequence_hash`, never through the BLAST adapter.

## Decision

1. **Unknown is not equality.** A tuple axis (`interface`, `host`, `readout`,
   `substrate`) is `unknown` unless both sides state it. Unknown core axes are
   never counted as matching and never contribute to a blocking verdict.
2. **`matched` and `blocks` are different facts.** `matched: true` says a prior
   carries the same mechanism. `blocks: true` says that hit alone makes the
   report `blocked`. A hit blocks only when the mechanism is stated on both
   sides and every core axis (`interface`, `host`, `readout`) is stated on both
   sides and equal. `substrate` is optional and is never part of the blocking
   test: absent on both sides means "not applicable", and stating it on one side
   only adds a clause to `note` rather than cancelling a block. Otherwise a more
   specific candidate would be less likely to be blocked, which is exactly the
   under-detection this ADR exists to remove. A `sequence` hit is
   `matched: false` because no mechanism is compared; `matched_axes:
   ["sequence"]` and `blocks` carry what it means.
3. **Every kind is compared.** `project` tuples are compared; a `mechanism`
   node collides on the mechanism; `host`, `readout` and `substrate` nodes
   collide on their axis; a `part` node collides on the sequence hash. The
   `blast` edge kind records that a candidate part aligns to a prior part.
4. **Sequences are normalised** (letters only, upper case) before hashing and
   before a BLAST query. High-confidence BLAST hits (identity and coverage
   ≥ 0.9) become blocking `sequence` collisions; weaker hits are ignored.
5. **Evidence is named.** Every hit carries `evidence: {prior_id,
   snapshot_hash?, span?}` taken from the prior's own record. A BLAST tabular
   line says nothing about the subject beyond its identifier, so such a hit
   carries no snapshot hash and is reported `unverified: true` — hashing the
   candidate's sequence there would present the candidate as its own prior
   evidence. A hit with neither a snapshot hash nor a span from the prior is
   marked `unverified: true` rather than being silently trusted or dropped.
6. **Markdown cells are escaped** before a collision table is rendered, so a
   label containing `|` or a newline cannot inject a row.

## Consequences

- A complete candidate is no longer blocked by a prior that omits a field.
- A prior that only states four fields can still produce interface whitespace
  but not a block; that is deliberate — identity of an interface needs all four
  core axes.
- `CollisionHit.matched` changes from `string[]` to `boolean`; the axis list
  moves to `matched_axes`. `packages/novelty` is private, so no public API is
  broken; `toBriefCollisions` output is unchanged.
- The CLI gains `latent novelty check <candidate.json>` with `--prior`,
  `--blast` and `--format md|json`, so the sequence path is reachable without a
  test harness.
- Reverting this ADR restores the old equality semantics; no data is migrated
  because nothing is persisted.
