# 0040 — An audit retention window, and a purge that takes the delivery row with it

- Status: accepted
- Date: 2026-12-02
- Decision owner: Owner (policy), implemented by Dev 1 on issue #283
- Context issue: #283
- Tier: T2
- Frozen paths: none touched (no ledger, verifier, gate-engine or promotion-rule file)

## Context

`#313` gave the audit trail a retention *window* — `LATENT_AUDIT_RETENTION_DAYS`,
default 90, upper bound 36500 — and a read-only report, but nothing deleted
anything, and the report's own doc comment said the destructive path had no
implementation yet. A retention policy that cannot delete is a claim, not a
control.

Deleting audit events is the one irreversible operation in this repository. It
touches two tables that the rest of the design treats as the record of what
happened (`events`) and as proof that a delivery happened (`outbox`), and it
takes an event out of a system whose premise is that a decision can be
reconstructed afterwards.

## Decision

1. **The window is validated once, at `auditCutoff()`.** A positive whole number
   of days, at most `AUDIT_RETENTION_DAYS_MAX` (36500). `Store.auditRetention()`,
   `Store.purgeAuditEvents()` and the CLI (`latent audit purge`, landed in this
   change) all reach it through that function, so they refuse the same values with
   the same `AuditRetentionError`, and 36500 itself stays a usable window. A
   too-large window would otherwise surface as a bare `RangeError` out of the date
   arithmetic.
2. **Nothing purges on its own.** No timer, no startup hook, no daemon: the
   default window is a policy number, and deletion happens only when a caller
   asks `Store.purgeAuditEvents()` and confirms it on the CLI: `latent audit purge
   --yes`, with `--dry-run` as the look-first path that deletes nothing.
3. **Two protection tables, not one.** `PURGEABLE_EVENT_TYPES` lists what may be
   deleted; `EVIDENCE_EVENT_TYPES` (`gate.decided`, `biosafety.refused`) is
   retained by default because a decision or a refusal rests on it, and is
   deleted only when the caller passes `includeEvidence: true`.
4. **The cutoff is compared as a moment, not as text.** `at` is caller-supplied
   text in a `TEXT` column: `"2026-09-02T22:00:00.000-05:00"` is an hour *after*
   a `2026-09-03T00:00:00.000Z` cutoff but sorts before it. The predicate is
   `julianday(at) < julianday(?)`; an unparseable `at` yields NULL, does not
   match, and is retained — fail-closed.
5. **An event and its delivery row are deleted in one `transaction()`**, the
   outbox row by `event_id` (the column that means "the event this payload
   proves"), never by `id`, which is only `enqueueOutbox()`'s convention. No
   foreign key cascades and none is added. `delivered_at` is not consulted: an
   acked row is deleted exactly like a pending one, because the outbox records
   delivery, not truth. `dryRun` selects the same rows and deletes nothing.
6. **A deleted row is not recoverable.** SQLite's WAL and the absence of
   `secure_delete` mean a purge is a *logical* delete; it is not an at-rest
   erasure, and a page may still hold the old bytes until it is reused or
   vacuumed. Do not describe a purge as cryptographic erasure.

## Alternatives

- **Delete only the events, keep the outbox rows.** Rejected: a delivered
  payload for an event that no longer exists is exactly the residue an audit
  trail has to explain, and nothing would ever collect it.
- **Delete the outbox rows by `id`.** Rejected: it works only while
  `id = event_id` holds by convention; the schema declares the columns
  independently, so a row whose id ever differed would be orphaned by a purge
  and invisible to an orphan check written against `id`.
- **Compare timestamps as strings and normalise `at` on write.** Rejected: it
  changes `appendEvent` for every caller and still leaves existing rows with
  offsets; the comparison belongs where the deletion happens.
- **Add a retention timer on `Store` open.** Rejected: an audit system that
  deletes on startup turns a deployment into an irreversible event, and the
  frozen rules want a human-owned decision.

## Consequences

- Reverting this change restores the previous behaviour (nothing is purged) but
  does **not** bring back rows a purge already deleted. Back up before running a
  purge against data whose loss is unacceptable.
- The purge deletes with one `IN (?, …)` list, one SQL variable per row; a run
  over SQLite's variable ceiling (~32766) throws and the transaction rolls back
  — fail-closed, and a chunked or subquery delete is the follow-up when a store is
  large enough to reach that ceiling.
- `deleted` reports the event count; the outbox rows are not counted separately.
  A store whose two tables are already inconsistent would report a smaller
  number than it removed.
