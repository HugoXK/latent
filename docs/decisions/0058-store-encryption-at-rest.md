# 0058 — Envelope encryption at rest, with the key outside the database

- Status: proposed (T3; a PASS at the tip and Owner approval are the gate)
- Date: 2026-12-06
- Decision owner: Latent Dev 2 (implementation); merge gate is the review PASS plus Owner approval
- Context issue: #168 (group G1: #165, #166, #167, #168)

## Context

A SQLite file was readable JSON: `fragments.data`, `ideas.data`, `claims.data`
and `events.data` held `JSON.stringify` output, so a copied database, a backup,
or a mis-filed artifact exposed every private fragment and every audit payload.
`docs/security.md` claimed AES-256-GCM that did not exist; `LATENT_MASTER_KEY`
was unused. Row scoping (#165) answers "another principal on the same file"; it
does not answer "this file is in a backup".

The threat is an offline reader of the file. It is not a compromised process:
a process that can read the environment can read the KEK by definition, and no
storage-level encryption changes that.

## Decision

1. **Envelope, not a single key.** A random 32-byte DEK encrypts rows with
   AES-256-GCM (one random 96-bit nonce per row, `v1:` + base64 envelope).
   The DEK is wrapped by a KEK that never enters the database. Rotation rewraps
   the DEK and bumps `keyring.key_version`; data rows are not rewritten.
2. **KEK source is the environment or a 0600 file.** `LATENT_STORE_KEK` is
   base64 (or 64 hex digits); `LATENT_STORE_KEK_FILE` is read only when the file
   is not group/world accessible. A malformed or short key is `ENC_KEY_INVALID`,
   not a silent fallback.
3. **Opening is fail-closed.** A database with a keyring row, or any sealed row,
   refuses to open without a KEK (`ENC_KEY_MISSING`). A plaintext database
   without a KEK still opens — every existing install would otherwise be stranded
   — and opening it *with* a KEK bootstraps an envelope; old rows stay readable
   and are sealed when they are next written.
4. **Encrypted columns.** `fragments.data`, `ideas.data`, `claims.data`,
   `events.data`, and `idea_versions.data` (the same idea JSON, archived). The
   last one is included because leaving the version history plaintext would put
   the same title and one-liner back into the file the decision is about.
5. **Tampering is an error, not a partial row.** A flipped ciphertext byte, a
   truncated envelope, or a key that does not unwrap the DEK throws
   `DECRYPT_FAILED`. No plaintext and no ciphertext is written to logs.
6. **The database is not the search index.** With `data` sealed, SQLite cannot
   `json_extract` a timestamp out of it; `listIdeas` therefore decodes and sorts
   in memory with the same `(created_at DESC, id DESC)` keyset rule. `searchMemory`
   already read rows and filtered in memory, so it keeps working, but a future
   full-text index would have to encrypt its terms or be declared out of scope.
   This degradation is deliberate and not a defect.

## Alternatives

- **Encrypt with one master key and no DEK.** Rejected: rotation would rewrite
  every row, which is the expensive and failure-prone operation envelope
  encryption exists to avoid.
- **Key from a prompt or a config file in the repository.** Rejected: the first
  would not work for a daemon, the second puts the key next to the ciphertext.
- **`sqlcipher` or a native encryption extension.** Rejected for now: an extra
  native dependency for one local file, and the repository already speaks
  `node:sqlite` without one.
- **Encrypt `briefs`/`gates`/`snapshots` too.** Out of scope for this card: their
  structured columns are read by SQL predicates and are not what the issue's
  plaintext scan names. `snapshots` is public source text by design (#174).

## Consequences

- A lost KEK loses the data. That is the point: there is no recovery path in the
  store, and the deployment must back the key up separately from the database.
- `Store.rotateKey(nextKek)` must be followed by re-opening with the new key; a
  rotation writes the keyring row in one transaction, so a crash leaves either
  the old or the new wrap, never a half-written one.
- A plaintext row written before encryption survives in the file until it is
  rewritten. `#168`'s scan proves *new* rows are sealed; an operator who needs a
  clean file rewrites or re-captures old rows. ADR 0057's backup pointer still
  applies.
- `brief_versions` and `spec_versions` bodies remain plaintext. They carry
  compiled artifacts, not captured fragments; widening encryption to them is a
  later card if the classification changes.

## Risk and rollback

The migration only adds an empty `keyring` table. Rollback is reverting the
commit: a build without encryption reads the `v1:` strings as opaque JSON and
fails, so the database must be restored from the backup the migration runner
takes before opening — the same path #206 uses. Keeping the key out of the
database is what makes that rollback meaningful.
