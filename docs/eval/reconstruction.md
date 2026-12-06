# Reconstruction quality (#194)

Reconstruction is `develop`, not `generate`: whether it was useful is measured by
what a person did next, not by how the prose reads. This document defines the
numbers `latent eval reconstruction` prints, the window they cover, and what they
cannot tell you.

## Events

Five event types, written to the `events` table, are the only input:

| Event | Written by | Meaning |
|---|---|---|
| `reconstruction.shown` | `develop`, inside the same transaction that stores the idea | one idea's variants were handed to a person |
| `reconstruction.accepted` | `latent variant accept` | the person took the variant as the working direction |
| `reconstruction.edited` | `latent variant edit [--diff-size N]` | the person changed it; `diff_size` records how much, when the caller knows |
| `reconstruction.kept` | `latent variant keep` | the person kept it for later without committing |
| `reconstruction.deleted` | `latent variant delete` | the person discarded it |

Events are append-only, like the rest of `events`: a deletion is a `deleted` event,
never a removed one, so a rate over a window stays reproducible after the fact.

**One command, one event.** The `variant` command is the only writer of the four
decision types, which is what makes "exactly one event per decision" a property a
test can assert. Decision payloads carry `{reconstruction_id, idea_id, variant, at}`
plus `diff_size` for an edit; a variant that is not one of the idea's hypotheses is
refused with `UNKNOWN_VARIANT` and writes nothing.

## The metric

`latent eval reconstruction [--days 7] [--json]` returns:

```json
{
  "shown": 40, "accepted": 25, "kept": 12, "edited": 6, "deleted": 3,
  "accept_rate": 0.625, "keep_rate": 0.3,
  "sample_size": 40, "low_sample": false,
  "bias_note": "自选样本：展示与否由用户决定，缺对照组，accept 率偏向愿意继续的人",
  "mean_edit_size": 7.5
}
```

- **The denominator is `shown` variants, not `accepted`.** `accept_rate = accepted /
  shown`, `keep_rate = kept / shown`. A rate computed over accepts can only rise,
  which is the measurement bug this card exists to remove. One `shown` event per
  develop carries its variant list, and each variant is one chance: an idea that
  offered three variants contributed three denominators. The same variants shown
  twice are still one chance each.
- **Decisions are paired by `reconstruction_id`, and only the latest one counts.**
  `reconstruction_id` is `"<idea-id>#<variant>"` on both sides. A command run twice
  (a retry, a shell loop, a double click) writes two rows but moves one count, so
  `accept_rate` cannot exceed 1; a person who accepts and then deletes is one
  decision — the delete — not one accept plus one delete. A decision whose shown
  event is outside the window is not counted either, so numerator and denominator
  are read from the same window. A decision with no readable `reconstruction_id`
  cannot be paired and is skipped, for the same reason a bad `at` is.
- **The window is `[now - days, now]`, inclusive at both ends.** An event with an
  unreadable `at`, or one outside the window, is skipped: a bad row must not widen
  the denominator.
- **`mean_edit_size` is `null`** when no edit carried a `diff_size`, rather than `0`,
  because "no edit measured" and "an edit that changed nothing" are different facts.
- **`low_sample` is `shown < 30`.** Below it, `bias_note` starts with
  `样本不足，仅作方向参考` and the text report says `(low)` beside `sample`. This is a
  disclosure, not a gate: the command still exits 0.

## Known biases

- **Self-selected sample.** Whether a reconstruction is shown at all depends on the
  user choosing to develop; there is no control group, so the rate describes the
  people who stayed, not the population.
- **No counterfactual.** A high accept rate does not prove the variants were good —
  a person may accept the best of three poor ones. The metric measures the
  disposition to continue, which is why `edited` and `deleted` are reported next to
  it instead of being folded into a single score.
- **Repeated commands and changed minds.** Both are handled by the pairing above,
  but the metric still cannot tell a deliberate re-decision from a retried command:
  the event log records what was written, not whether a person meant it. Reading a
  rate as a count of people is therefore wrong twice over — one person can produce
  several `reconstruction_id`s across ideas, and one idea's three variants count
  three times.
- **Window boundaries are per event, not per episode.** A variant shown at 23:59 on
  day 8 and decided at 00:01 on day 1 of the window is not counted at all: the
  showing fell outside. That direction of error is deliberate — it loses a data
  point rather than inflating a rate — and it is why the counts are reported next
  to `sample_size` instead of as a headline percentage.
- **Not a gate.** The card's target (>60% accept, >30% keep) is a direction. Nothing
  in the compiler or the gate engine reads these numbers, and no target is enforced.

## Deliberate deviation from the card

The card's AC1 asked `latent confirm` and `latent decide` to emit
`reconstruction.accepted`. In this tree those commands act on the assumption ledger
(`decideAssumption(s)`) and the gate engine (`decideGate(s)`) — neither receives a
variant, so instrumenting them would attach a variant-shaped payload to an event
with no variant. Instead the four decision events come from the new `variant`
command, and `confirm`/`decide` write what they always wrote. Any report that claims
those commands feed this metric is wrong; the events table is the check.
