# 0057 — Transcription is a local subprocess, and media is content-addressed

- Status: proposed (T2; a PASS at the tip is the gate)
- Date: 2026-12-05
- Issue: #190 (W5-06)
- Numbering: `0056` is `#430`'s duplicate-idempotency-header record; this one
  claimed `0057` by pushing the file, per `docs/decisions/README.md`.

## Context

`README.md` promises voice, image, link and sketch captures, but `CaptureOptions`
had no `kind`: every fragment was written `kind: "text"` and the server dropped
the field it had declared. The schema already reserves `kind`, `media`, `source`
and `language`, so this is wiring, not a migration.

Two questions could not be answered by the schema:

1. Where does the transcript come from, if Latent is local and carries no model?
2. What is `media`, and what happens to the original byte stream?

## Decision

**1. Transcription is a subprocess, never a dependency.** `packages/core` gains
`Transcriber` and `Ocr` ports; `packages/adapters/src/transcribe.ts` implements
them by running `LATENT_WHISPER_BIN` or `LATENT_TESSERACT_BIN`. No npm package,
no model weights in this repository, and no network call — the README's "local"
is a hard constraint, and a cloud ASR would be a privacy change this card is not
allowed to make.

The tests never run a real model: `packages/adapters/test/fixtures/fake-whisper.sh`
and `fake-tesseract.sh` answer `--version` and one transcript, so the contract is
pinned without a multi-gigabyte dependency.

**2. A missing binary is a refusal, not a text capture.** An unset
`LATENT_WHISPER_BIN`, an unreadable file or an unsupported extension raises
`TRANSCRIBER_UNAVAILABLE` / `MEDIA_UNREADABLE`; the capture writes no fragment.
Falling back to `kind: "text"` would store the operator's command line as the
fragment's content and quietly lose the recording.

**3. Provenance is the binary's own answer.** `source` is
`transcript:<basename>@<version>` with the version taken from `--version`
(`unknown` when the binary cannot say), `media` is the lowercase hex sha256 of
the original, `language` is the adapter's answer, and `content` is the
transcript. A model name we guessed would be a claim we cannot check.

**4. The original is retained, content-addressed.** `--media <path>` copies the
file to `LATENT_MEDIA_DIR` (default `data/runtime/media/`) as
`<sha256><ext>`; the same bytes twice is one blob. Keeping it is
deliberate: a transcript can be wrong, and the recording is the only way to re-run a better
transcriber later. `latent memory delete` removes the blob with the row and
reports `removed <bytes>`; nothing else deletes it.

## Consequences

- An operator must install whisper.cpp or tesseract to use non-link kinds; the
  CLI says which variable is missing. CI uses the shell stand-ins, so the suite
  stays dependency-free.
- `media` is a hash, not a path: the database never records where the operator
  keeps their files, and D2's "stdout does not contain the path" holds by
  construction rather than by redaction.
- Retention is a runtime directory (`data/`, already gitignored), so a Blob
  cannot be committed by accident. Encryption is not in scope — #168 owns it,
  and if it must apply to media this record is superseded and the card re-tiers.
- The web console renders kind, transcript and provenance but does not upload;
  the upload surface stays with the capture UI card.

## Alternatives rejected

- **An npm ASR package** — pulls weights or a cloud call; both violate the local
  constraint.
- **`media` as a path** — the path leaks the operator's filesystem into the
  fragment and into any export.
- **Delete the original after transcribing** — irreversible; a wrong transcript
  would then be the only record.
- **Best-effort text capture on failure** — the silent downgrade the card exists
  to remove.
