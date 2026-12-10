# 0099 — Retained media blobs use the store envelope, and a missing key is a refusal

- Status: proposed (T3: a PASS at the tip and Owner approval are the gate)
- Date: 2026-12-09
- Decision owner: Latent Product, on the Owner's authority for the v0.4 security boundary
- Context issue: #582, with #168 and #190

## Context

`#168` encrypts the free-text `data` columns under a per-database DEK wrapped by
a KEK outside the database (ADR `0093`). `#190` keeps the original of a voice or
image capture in a content-addressed directory (`retainMedia`, default
`data/runtime/media/<sha256><ext>`). The blob was outside the envelope: a copied
`data/` directory exposed the recording even when every database row was sealed,
and no command reported that state.

## Decision

**One key lifecycle.** A retained blob is sealed under the store's existing DEK,
with the same AES-256-GCM construction and the same `v1:` envelope the row
encoder writes. `Store.sealBlob` and `Store.openBlob` are the only read/write
pair; the CLI never reaches into the keyring. The envelope encrypts the original
bytes directly (`sealBytes`/`openBytes`) rather than their base64 text, so a
blob grows by one base64 expansion plus the nonce and tag, not two. The file name
stays the plaintext sha256 plus the original extension, so dedupe and the
fragment's `media` field are unchanged.

**A key decides the posture, not the file type.** When `LATENT_STORE_KEK` (or
`LATENT_STORE_KEK_FILE`) is set, a new capture is sealed before it is written and
the original bytes never touch the media directory. Without a key the store
itself is plaintext (`#168` keeps a pre-encryption database openable), so the
blob is a plain copy; the deployment is plaintext end to end and the documentation
says so. There is no third state where the database is sealed and new media is
not.

**A missing or wrong key refuses.** A sealed blob read without a key is
`ENC_KEY_MISSING`; a blob sealed under another key is `DECRYPT_FAILED`. Neither
path returns ciphertext, and `latent ops media-check` reports the blob with
`plaintext_bytes: null` rather than a size a caller could mistake for content.

**Migration is explicit.** `latent ops media-check [--json]` names every blob as
`sealed`, `plaintext` or unreadable, and exits `1` while any blob is plaintext or
cannot be opened. `latent ops encrypt-media [--dry-run] [--json]` seals legacy
plaintext blobs through a temporary file and a rename, refuses with
`ENC_KEY_MISSING` before touching the directory when no key is open, and is
idempotent. Nothing migrates on startup or on capture.

## Alternatives

- **A separate media content key.** Rejected: two key lifecycles means two
  rotation stories, two backups and two ways to lose the data. The store DEK is
  already the boundary.
- **Always require a KEK for `--media`.** Rejected for this card: it would make a
  local-first `capture --media` fail on the default installation while the
  database remains plaintext. Making encryption mandatory is a product decision
  for the hosted boundary, not a silent side effect of a media fix.
- **Encrypt with an OS keychain key.** Out of scope: no keychain integration
  exists, and adding one would not cover a copied directory on another machine.
- **Store the plaintext size in a header.** Rejected: the ciphertext size is
  observable anyway; the report decrypts when it can and says `null` when it
  cannot.

## Consequences

- The blob grows by the base64 expansion of the envelope (about one third) and
  the authentication tag; a 10 MB recording is about 13.4 MB on disk. The
  content-addressed name is still the hash of the plaintext, so dedupe is by
  original bytes, not ciphertext.
- Existing plaintext blobs stay plaintext until `latent ops encrypt-media` runs.
  `latent ops media-check` makes that visible and exits non-zero; it does not
  rewrite anything.
- `latent memory delete` removes the sealed file exactly as it removed the
  plaintext one; the size it reports is the stored (cipher) size.
- A deployment without a key cannot satisfy "not readable as plaintext"; that is
  the same posture as its database, and the README no longer claims otherwise.

## Risk and rollback

The write is a temp file plus `rename`, so a crash leaves either the old blob or
the new one, never a half-written file; a failed rename removes the temp. The
database, the keyring and the fragment row are untouched. To roll back, restore
the media directory from a pre-migration backup; a sealed blob is not readable
without the key that wrote it, so keep the KEK with the backup. `rotateKey()`
rewraps the DEK and therefore also covers blobs written before the rotation;
there is no per-blob key version to migrate.

## Reconsider when

- A hosted media service or object storage is added: the blob leaves the local
  directory and the store DEK is no longer the right boundary.
- Encryption becomes mandatory for a deployment mode (for example, hosted
  multi-tenant): then `--media` must refuse without a key, and this ADR's
  "plaintext end to end" branch is removed.
- Media grows beyond the size where base64 expansion is acceptable: a binary
  envelope with the same primitives is a format change behind the `v1:` prefix.
