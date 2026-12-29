# 0107 — Durable calibration pairs in an owner-scoped ledger

- Status: proposed (T2; a PASS at the tip is the gate)
- Date: 2026-12-20
- Decision owner: Dev Lead, from the #710 design record (comment 7881505363)
- Context issue: #710

## Context

`Calibrator` (`packages/core/src/ports.ts`) has one write method,
`record(prediction, outcome)`, and its only implementation is
`InMemoryCalibrator`. A pair therefore disappears when the process exits.
`latent eval calibration` (`apps/cli/src/index.ts`) worked around that by
rebuilding its report from `outcomes` plus `constraint_states` through
`calibrationFromOutcomes`; it never read a stored prediction/outcome pair.

The card selected option A from its design record: a new append-only,
owner-scoped `calibration_records` table, a `StoreCalibrator` that implements
the unchanged port against it, and a store read path for the CLI. A store schema
change is T2, so this record is required. The card rules out a port change, an
HTTP route, a backfill of historical outcomes, and a change to `wilsonInterval`
or the bin math.

## Decision

1. **A new table, appended after the keyring migration.** `calibration_records`
   has `id INTEGER PRIMARY KEY AUTOINCREMENT`, `owner_id TEXT NOT NULL` (no
   default and no reliance on `#applyOwnerScoping`), `prediction_id TEXT NOT
   NULL`, `confidence REAL NOT NULL CHECK (confidence >= 0 AND confidence <= 1)`,
   `outcome_id TEXT NOT NULL`, `success INTEGER NOT NULL CHECK (success IN (0,
   1))`, and `recorded_at TEXT NOT NULL`, with an index on `(owner_id,
   recorded_at, id)`. The migration is appended to `MIGRATIONS`; `SCHEMA_VERSION`
   follows its length. There is no update or delete method, so a correction is a
   new row and the old row remains readable.

2. **`StoreCalibrator` keeps the port unchanged.** It implements `Calibrator`
   and is constructed with the store, the owner id, and an optional clock (for
   deterministic tests). `record(prediction, outcome)` calls the store's
   owner-scoped `appendCalibrationRecord` with that owner and clock time; a
   missing owner is refused at the store boundary before any row is written.
   `InMemoryCalibrator` stays for tests.

3. **The read path is owner-scoped and explicit.** `Store.listCalibrationRecords`
   selects only that owner's rows, ordered by `recorded_at` then `id`, and returns
   `CalibrationPair` values. The new `calibrationFromPairs` in
   `packages/core/src/calibration.ts` maps each pair into a `CalibrationRecord`
   for the existing `calibration()`: the prediction id becomes `idea_id`, the
   outcome's boolean becomes `success`, and `recorded_at` becomes `decided_at`.
   `latent eval calibration` now calls that read path. The report's five fields,
   the Wilson interval, and the bin math are unchanged.

4. **The pair is the observation, and the first decision still wins.** The port
   has no idea id or answered-variable field, so `prediction.id` is the
   calibration key: one prediction contributes at most one observation. A later
   pair for the same prediction is appended but not scored, because
   `calibration()` already keeps the earliest `decided_at`. A pair has no
   `predicted_at`, so there is no prediction-before-decision comparison to make;
   `recorded_at` that is missing or unreadable is still excluded. Every stored
   pair carries a boolean outcome, so the CLI path reports
   `excluded_unlabelled: 0`.

5. **The HTTP path is deliberately untouched.** `GET /v1/calibration` and
   `calibrationFromOutcomes` keep scoring outcomes against answered constraint
   variables. The two readers have different admission rules and different
   keys; the API documentation names both rather than pretending one replaced
   the other. No historical outcome is backfilled into the ledger.

## Alternatives

- **A. New table, `StoreCalibrator`, store read path, CLI reads the table** —
  chosen: durable, owner-scoped and consistent with the store's migration and
  owner rules.
- **B. A JSON or JSONL file under `data/`** — rejected: no owner isolation or
  atomicity, and it creates a second source of truth beside SQLite.
- **C. Reuse `events` or `outcomes` rows** — rejected: that couples an audit or
  read model to calibration pairs, which have no clean read path there.
- **D. Keep in-memory only** — rejected: losing pairs on exit is the defect.

## Consequences

- Pairs survive restart and the CLI has a stored read path; owner isolation is
  testable with a second owner's empty view.
- The CLI's observation unit changes from an answered variable to a stored
  prediction/outcome pair, and its excluded-unlabelled count is now always zero.
  That is a visible consequence of the unchanged port, not a bin-math change.
- Historical outcomes are not backfilled. A store can have outcomes that the
  ledger does not know about, and the HTTP reader can have observations the
  ledger cannot reconstruct.
- One additive migration and one ADR are the cost; no existing table or row is
  rewritten.

## Risk and rollback

The risk is a migration or owner-scoping defect in the new table. The table is
additive and the read and write methods are new, so reverting the pull request
before a database is opened at the new version restores the in-memory-only
behaviour and leaves existing tables untouched.

Once a database has been opened by this build, its `PRAGMA user_version` is
ahead of the previous build; that build refuses to open it by design (`#206`).
Rollback at that point is restoring the migration backup taken before the open
(the store's `path.bak-<timestamp>` file), not opening the file with the older
build. The new table can also remain unused, but it does not make a downgrade
safe for the rest of the schema.

## Reconsider when

Revisit if this read path duplicates `outcomes` enough that one model should
replace the other, if record volume makes the CLI read slow, if a hosted or HTTP
calibration read is requested, or if the `Calibrator` port grows an explicit
idea or answered-variable field that would justify a different key.
