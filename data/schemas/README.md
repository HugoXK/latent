# Schemas

JSON Schema **2020-12** for the primitives and the model wire contract. The schemas
are canonical; runtime types are generated from them. A change needs an ADR (see
[`../../docs/decisions/`](../../docs/decisions/)), a migration note and a fixture.

| Schema | Primitive | Required by |
|---|---|---|
| [`fragment.schema.json`](fragment.schema.json) | Fragment | Capture |
| [`constraint-state.schema.json`](constraint-state.schema.json) | Constraint state | Interviewer |
| [`claim.schema.json`](claim.schema.json) | Claim | Ledger |
| [`idea.schema.json`](idea.schema.json) | Idea | Reconstruction, gates |
| [`gate.schema.json`](gate.schema.json) | Gate | Gate engine |
| [`brief.schema.json`](brief.schema.json) | Brief | Compiler |
| [`edge.schema.json`](edge.schema.json) | MemoryEdge | Memory graph |
| [`replay-case.schema.json`](replay-case.schema.json) | ReplayCase | Replay harness |
| [`reconstruct-output.schema.json`](reconstruct-output.schema.json) | ReconstructOutput | Model adapter (`parseContent`) |
| [`outcome.schema.json`](outcome.schema.json) | Outcome | Store (append-only outcomes, priors) |

`replay-case.schema.json` refers to `constraint-state.schema.json` and
`fragment.schema.json` by `$id`. `reconstruct-output.schema.json` is the model
wire contract: it is validated, never stored, so it carries no
`schema_version` and needs no migration. The loader registers every schema before it
compiles a validator, so the references resolve.

## Validate

```sh
python3 - <<'PY'
import glob, json
for path in sorted(glob.glob("data/schemas/*.schema.json")):
    with open(path, encoding="utf-8") as fh:
        json.load(fh)
    print("ok", path)
PY
```

The CI workflow runs the same check and fails on invalid JSON.

## Rules encoded in the schema

- A `Claim` always carries a `status`, a `confidence` and a `confidence_basis`. It
  cannot be "just text".
- A `Claim` with `status: verified` should have at least one source with a `span`
  (the runtime enforces this; the schema permits an empty list for `unknown`).
- An `Idea` always has at least one hypothesis. There is no single-answer idea.
- A `Gate` always names a `falsifier` and a `fallback`. A gate without a falsifier
  is not a gate.
- A `Gate` with `hard: true` is decided by a human; the gate engine rejects a
  model decision.
- A `Brief` must list at least one unknown. A brief with no unknowns is suspect.
- An `Outcome` is append-only: the store refuses a second write of the same `id`,
  and a correction is a new outcome whose `supersedes` names the row it corrects.
  `decision` is one of `approved` / `tested` / `shipped` / `abandoned`; `notes` is
  free text and never a substitute for `realised_success`.


## Model wire contract caps

`reconstruct-output.schema.json` is the one place the caps live; the adapter
reads it, it does not restate them. Every object level is
`additionalProperties: false`, so a root `confidence_basis` or a per-hypothesis
`assumption_ids` is rejected rather than silently dropped.

| Path | Rule |
|---|---|
| `title` | 1..200 characters |
| `one_liner` | 1..400 characters |
| `hypotheses` | exactly 3, one per variant (`conservative`, `ambitious`, `cross_domain`) |
| `hypotheses[].statement` | 1..2000 characters |
| `assumptions` | 1..20 entries; `statement` 1..1000 characters |
| `claims` | 1..50 entries; `text` 1..2000 characters; `status` `inferred`/`unknown` |
| `open_questions` | 0..20 entries; `question` 1..500 characters; `variable` 1..200 characters |
| `confidence`, `expected_information_gain` | number in `[0, 1]` |
| `confidence_basis` | `"C"` only: a model is not a source |

The per-variant uniqueness rule is enforced in
`packages/adapters/src/model-reconstructor.ts` (`parseContent`), because JSON
Schema cannot express "one of each enum value" without `contains`/`minContains`
gymnastics. The cap values are contract values, not performance tuning.

## Versioning

- `schema_version` is a string on every object.
- The schema `$id` is stable per version (`.../fragment.schema.json`); a breaking
  change publishes a new file name or a new major path.
- Additive fields do not bump the API version.
- Stored objects keep their `schema_version`; a migration reads the old version and
  writes the new one, never in place.

## Fixtures

Fixtures live next to the tests in the runtime repository (`v0.2`). Every new
required field needs at least one fixture. A fixture that fails schema validation
is a build failure.
