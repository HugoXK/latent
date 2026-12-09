# Restore drill

A backup that has never been restored is a hope, not a recovery plan. The drill
takes a backup file and proves three things at once: the file is a valid SQLite
database, it opens under **this** encryption key and schema, and the rows in it
are all still there.

```
latent ops restore-drill --db data/runtime/latent.sqlite --backup /backup/latent.sqlite
latent ops restore-drill --db data/runtime/latent.sqlite --backup /backup/latent.sqlite --json
```

`--db` is the live database the backup was taken from; `--backup` is the copy to
drill. Neither file is written: the command copies the backup into a temporary
directory and probes that copy through the real `Store` (so the KEK, the envelope
and the migration runner are exercised rather than simulated); it compares every
table's row count and `PRAGMA user_version`, reads one idea with its claims and
audit events, and removes the temporary directory in a `finally`. The backup file
itself is never opened, so no `-shm`/`-wal` appears beside it and a backup that
sits on read-only media drills.

## What a pass means

- `integrity_check` returned `ok` for the live database and the backup.
- The backup opened with the configured `LATENT_STORE_KEK` / `LATENT_STORE_KEK_FILE`.
- Every table has the same row count in the source and the restored copy.
- `schema_version` did not change while restoring.
- One representative idea, its claims and its events are readable.
- The temporary copy is gone.
- The backup's directory is unchanged: the drill never opens the backup file, so
  no `-shm`/`-wal` was created beside it.

## What it does not mean

- It does not prove the blob directory (`LATENT_MEDIA_DIR`) is intact. Media is
  not part of the SQLite backup; check it separately.
- It does not cover an online copy taken while another writer is active, remote
  storage or point-in-time recovery. Those are out of scope for this command.
- It does not re-verify every claim. The representative read proves the rows
  decode; it is not an evidence audit.
- It does not accept an older but valid recovery point. The counts are compared
  with `--db`, so a backup taken before later writes fails
  `BACKUP_RESTORE_MISMATCH`; point `--db` at the database that backup came from,
  or at a copy restored from it.
- A pass today does not schedule tomorrow's drill. Run it after every backup you
  intend to rely on.

## Refusals

| Code | Exit | When |
|---|---|---|
| `BACKUP_NOT_FOUND` | `2` | `--db` or `--backup` does not exist |
| `BACKUP_INTEGRITY_FAILED` | `1` | a file is not SQLite, or `integrity_check` is not `ok` |
| `BACKUP_SCHEMA_TOO_NEW` | `1` | the backup's `user_version` is ahead of this build |
| `BACKUP_RESTORE_MISMATCH` | `1` | a table count or the schema version differs after restoring |
| `ENC_KEY_MISMATCH` | `1` | the backup's data key does not unwrap with this KEK |

Every refusal leaves stdout empty, leaves no temporary copy behind, writes
nothing to either input and creates nothing beside either file: the drill copies
`--db` and `--backup` into its temporary directory and opens only the copies,
never the originals. Each copy is removed in a `finally` and `temporary_removed`
reports the result. The command is implemented by `restoreDrill` in
`packages/store/src/index.ts` and tested in
`packages/store/test/restore-drill.test.ts` and
`apps/cli/test/restore-drill.test.ts`.
