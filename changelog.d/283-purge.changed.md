audit events: a bounded retention window, and a purge that takes each event's outbox row with it

The retention window is now validated at every entry point. `auditCutoff()` owns the
whole contract — a positive whole number of days, at most `AUDIT_RETENTION_DAYS_MAX`
(36500) — and `Store.auditRetention()` calls it, so a window of 36501 or more is
refused with an `AuditRetentionError` that names the bound, in place of the bare
`RangeError` the cutoff arithmetic used to throw. 36500 itself stays a usable window.

`Store.purgeAuditEvents()` deletes the events past the window and the outbox row for
each, in one transaction. `outbox.id` is the event id and no foreign key cascades, so
the delivery row is deleted explicitly and `delivered_at` is not consulted: an acked
row is deleted no less than a pending one, and a payload cannot outlive the event it
proves. `dryRun` reports the same selection and deletes nothing, and the purge never
runs on its own. The CLI half (`latent audit purge`) lands separately, so each half is
revertable on its own.
