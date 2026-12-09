# 0038 — A taste model over explicit signals, with a fixed feature set and a real opt-out

- Status: proposed (T2; a PASS at the tip is the gate)
- Date: 2026-12-08
- Decision owner: Latent Dev 3, on the card's authority; T2 merge needs the
  reviewer PASS (no owner approval required for T2)
- Context issue: #200 (W7-04, depends on #198)

## Context

The system records what a person did with a reconstructed variant — `#194` writes
exactly one `reconstruction.accepted|edited|kept|deleted` event per decision — but
nothing reads those rows back. A person who keeps one style of statement and
deletes another gets no benefit from having said so, and the product principle
"personalised but not a black box" has no artefact to point at.

The card asks for four things at once: learning from explicit feedback,
explainable features, a declared cold-start policy, and an opt-out that a test can
observe. It explicitly excludes a schema change and a new table.

## Decision

1. **The signals are the decision events that already exist.** Learning folds
   `reconstruction.kept`, `reconstruction.edited` and `reconstruction.deleted`;
   `reconstruction.accepted` is deliberately excluded, because accepting converts
   the variant into the idea rather than expressing a preference about it. The
   fold lives in `packages/core/src/taste.ts` (`TASTE_EVENT_SIGNALS`), and a test
   asserts the names against the events `recordReconstructionDecision` writes, so
   a rename cannot silently stop learning.

2. **The feature set is fixed, small and lexical.** In order: `evidence` (cue
   words such as `measured`, `because`, `cited`, as a density per twenty tokens),
   `specificity` (numeric tokens), `hedging` (`may`, `might`, `perhaps`, …) and
   `brevity` (inverse length). Every feature is `[0, 1]`, so a longer statement is
   not "more evidence". The order is exported as `TASTE_FEATURES` and `explain()`
   never reorders: the CLI, the JSON and the tests all read the same array.

3. **Weights are a pure function of the signal list.** `learnWeights()` takes the
   mean signed feature vector (`keep +1`, `edit +0.5`, `delete −1`), clamped to
   `[-1, 1]` and rounded to four decimals. No RNG, no clock, no iteration order
   beyond the list: the same twenty signals learn the same weights twice, and
   `explain()` answers the same bytes twice.

4. **Cold start is a declared policy, not a zero.** With no signals every weight
   is `0`, `score()` is `0.5`, and the reason is literally `cold-start default`.
   `show()` reports `samples: 0`; nothing pretends to know a preference that no
   one expressed.

5. **The state is event-sourced through the existing append path.** The store
   already has an `events` table and an owner-scoped `appendEvent`/`listEvents`.
   The model reads `reconstruction.*` as its samples and a `taste.cleared`
   baseline plus the last `taste.enabled`/`taste.disabled` marker as its control
   state; each learning step appends one `taste.learned` audit row with the weights
   it recorded. There is no preferences table and no schema change
   (`git diff --stat data/schemas` is empty).

6. **Opt-out is observable.** `taste disable`, or `LATENT_TASTE=off` (which wins
   over the stored marker), makes `explain()` return `{disabled: true,
   features: [], score: null}` and makes `record()` write nothing at all. A test
   counts `taste.learned` rows before and after a decision while disabled: zero
   new rows. `clear` and `disable` themselves are control rows, so they are
   allowed while disabled — otherwise an operator could not record that the next
   process should start off. `enable` starts a fresh window: a decision made
   while the model was off was not opted in, so it is never learned
   retroactively.

7. **`clear` moves the baseline, it does not rewrite history.** The next `show()`
   is byte-identical to a fresh install (`samples: 0`, weights `0`), and the
   reconstruction rows stay on the record because deleting them would delete the
   `#194` metric too.

8. **The opt-in hook sits where the decision event is written.** The card's slice
   named `memory.ts`; that file owns the typed memory edges and does not import
   `application.ts` (the dependency runs the other way), so a hook there would
   have to re-derive what the decision already wrote. The hook is instead one
   optional collaborator on `createApplication({ taste })`, called from
   `recordReconstructionDecision` after the event is appended. A
   `createApplication` without it behaves byte-for-byte as before.
   `memory.ts` is unchanged for this card.

## Alternatives

- **A `preferences` table.** Rejected: the card's AC6 says the existing append
  path, and the event rows are already the audit trail the rest of the system
  trusts. A table would need a migration, a schema, and its own transaction to
  stay consistent with the events it summarises.
- **Learning from implicit signals (opens, dwell time).** Rejected by the card's
  slice and by the honesty rule: a click is not a keep.
- **A model call or an embedding.** Rejected: unexplainable, non-deterministic,
  and it would need a budget the card does not grant.
- **Include `accept` as a positive signal.** Rejected: it converts the variant
  into the idea, so counting it as taste would double-count the keep that a
  person did not have to make.
- **Persist the weights only (`taste.learned` read back).** Rejected: a read that
  trusts a stale snapshot instead of the rows that produced it cannot answer why
  a weight moved, and the fold is cheap.

## Consequences

- A lexical feature set is coarse. It cannot see whether a claim is *true*, only
  whether a statement is written in an evidenced style. The ADR says so; the
  score is a preference, never a verification, and it never decides a gate.
- An idea or variant deleted from the store makes its signal unresolvable. The
  model skips it rather than inventing text, so `samples` can be smaller than the
  number of `reconstruction.*` rows; nothing in the merge path depends on the
  count.
- `edit` counts `+0.5` regardless of `diff_size`. A large edit is closer to a
  delete, but the card does not ask for a size-sensitive weight and inventing one
  would make the feature unreported in `explain()`.
- `taste.learned` rows grow with decisions. They are audit rows like every other
  event, so the existing retention window and the `#283` purge cover them.

## Risk and rollback

Risk: a caller passes `taste` to `createApplication` and expects learning even
when the operator disabled it. The model answers `learned: false` and writes
nothing, which is the documented behaviour and is tested in core; the CLI half
lands with `#608`.

Rollback: revert the commit. `taste.ts` is new, the CLI command lands in `#608`,
and the `application.ts` change is one optional option plus one guarded call;
without the option the pre-card behaviour is unchanged. The events the model
wrote are inert to every other reader.

## Verification

`Ran:` at the tip, with `TMPDIR` inside the tree:

```sh
TMPDIR=$PWD/.tmp-dsh node --import tsx --test packages/core/test/taste.test.ts
TMPDIR=$PWD/.tmp-dsh node --import tsx --test apps/cli/test/cli.test.ts
TMPDIR=$PWD/.tmp-dsh pnpm check
git diff --stat data/schemas     # empty
```

## Reconsider when

A second signal family is proposed (a keep is not enough), a feature needs a
value outside `[0, 1]`, or a deployment needs cross-owner preferences. Each of
those reopens the feature set, not the event fold.
