# Weekly resurfacing eval

`latent eval resurfacing [--json]` is the acceptance report for the `v0.4`
criterion in [`docs/roadmap.md`](../roadmap.md): "Weekly resurfacing produces
>= 1 accepted connection per active user; no silent edits".

It is a read. The report comes from the append-only `#714` resurfacing log; the
command never writes an event and never changes an idea.

## Event source

| Event | Writer | Meaning |
|---|---|---|
| `resurface.shown` | `recordResurfacingShown` | one unique `(owner, digest window, idea)` item was put in front of the owner |
| `resurface.accepted` | `recordResurfacingDecision(..., "accepted")` by a human principal | the owner took the connection |
| `resurface.ignored` | `recordResurfacingDecision(..., "ignored")` by a human principal | the owner saw it and did not take it |

Each event carries `owner_id`, `idea_id`, `digest_window`, a stable
`rsf_<sha256(owner, window, idea)>` id, `principal_id` and `principal_kind`.
The stable id includes the owner, so one owner's showing cannot pair with
another owner's decision.

`latent digest` is still a ranking with no idea edits, but it now records one
`resurface.shown` event per returned item for the digest's ISO week. The
weekly-digest acceptance harness in
[`apps/cli/test/resurfacing-eval.test.ts`](../../apps/cli/test/resurfacing-eval.test.ts)
drives the real `latent digest`, which writes those showings, records some
accepts and ignores through the `#714` API, and then runs this report. Accept and
ignore decisions remain explicit human actions; the digest never writes them.
The eval command itself consumes the events those writers produced.

## Window and clock

`LATENT_NOW` (ISO 8601) is the harness clock. With no clock override the command
reads the system clock once. The window is the UTC ISO week of that instant,
written as `YYYY-Www` (`2026-12-22T07:00:00Z` is `2026-W52`), and the same
string is used to filter `digest_window` on every event. The report writes the
same instant to `generated_at`. A window from another week is not in the sample;
pass a clock in that week to inspect it. An unparseable `LATENT_NOW` is a
`USAGE` refusal, exit `1`.

The command is owner-scoped: it reads `LATENT_OWNER_ID`, like the rest of the
CLI. The core function `resurfacingEvalReport(events, {now})` groups a synthetic
or real log by each event's `owner_id`, so the same report shape can be produced
for several owners. The per-owner rows are the evidence the criterion is stated
over.

## Recording a decision

`latent resurface <accept|ignore> <idea-id> [--window YYYY-Www] [--json]` (#764)
is the CLI surface of `recordResurfacingDecision`. It writes no showing and adds
no second decision rule: the application owns the owner scope, the human-principal
check and the one-event-per-`(window, idea)` constraint. A repeated same decision
returns the existing event; a conflicting second decision is
`RESURFACE_ALREADY_DECIDED`, exit `1`, with no extra event.

The window defaults to the same UTC ISO week as the report, from `LATENT_NOW` when
set or from the system clock read once; `--window` overrides it. An unknown idea
is `NOT_FOUND` and uses the CLI's global exit `2` mapping. An empty or
whitespace-only window is `INVALID_DIGEST_WINDOW`, exit `1`; an unparseable
`LATENT_NOW` is `USAGE`, exit `1`, even when `--window` is supplied. The command
never auto-accepts.

With `--json` the normal envelope's `data` is
`{event_id, type, stable_id, idea_id, digest_window}`; without it the command
prints one line naming the decision and window. The CLI only parses the verb and
prints the result; the application remains the single writer and the single
enforcer of the human-decision rule.

## Report

`--json` keeps the normal `{ok, command, data}` envelope. `data` is:

```json
{
  "generated_at": "2026-12-22T07:00:00.000Z",
  "digest_window": "2026-W52",
  "users": [
    {
      "owner_id": "local",
      "digest_window": "2026-W52",
      "shown": 2,
      "accepted": 1,
      "ignored": 1,
      "accept_rate": 0.5,
      "sample_size": 2,
      "active": true
    }
  ],
  "active_users": 1,
  "shown": 2,
  "accepted": 1,
  "ignored": 1,
  "accept_rate": 0.5,
  "sample_size": 2
}
```

- `shown` is the denominator and `sample_size` equals it. `sample_size` is
  disclosed per user and for the whole log. It is the number of unique
  `resurface.shown` items in the window, not the number of decisions.
- `accept_rate` is `accepted / shown`, rounded to four decimal places. A
  decision without a matching showing is not counted and does not enter the
  denominator.
- A shown item with no decision stays in the sample. A zero-accepted window is
  reported as `accepted: 0`, `accept_rate: 0` and its real `sample_size`, not
  omitted. The human form prints the same zero.
- An `active` user is one with at least one shown item in the window. Users with
  no showing in this window stay visible with `active: false`; they are not in
  `active_users`. `sample_size` on the aggregate is the sum of the per-user
  sample sizes, and `accept_rate` on the aggregate is `accepted / shown` over
  the whole report, not an average of per-user rates.

The human form is one header, the aggregate sample line, and one line per owner;
no percentage is printed without its denominator.

## No silent edits

A resurfacing showing is telemetry, not an edit. The guard
`assertNoSilentResurfacingEdits` snapshots the full JSON of each idea before the
digest runs and compares it afterwards. Any changed, added or removed idea
throws `ResurfacingSilentEditError` naming the idea ids. The fixture test wraps
the real digest with the guard and separately feeds it a deliberately mutating
digest to prove the guard fails; a status or version change cannot ship as a
quiet side effect of a digest.

## Determinism and limits

The report has no network client, no model and no system-clock read when
`LATENT_NOW` is set. The same event log and instant produce byte-for-byte the
same JSON. The sample is local and small by design: it covers only owners whose
`resurface.shown` events are in this store. `latent digest` now writes those
events, but local weekly usage must still contribute the accept and ignore
decisions. This report measures the log; it does not claim the `v0.4` criterion
is met until real weekly usage contributes both.
