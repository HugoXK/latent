import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { DatabaseSync } from "node:sqlite";

/**
 * `#582` — retained media follows the store envelope.
 *
 * The red state at `main 99d18ae` is a plaintext file under `LATENT_MEDIA_DIR`
 * even when `LATENT_STORE_KEK` is set. These tests capture through the real CLI,
 * read the bytes on disk, and exercise both the read side (`ops media-check`)
 * and the migration command (`ops encrypt-media`).
 */

const root = fileURLToPath(new URL("../../..", import.meta.url));
const cli = join(root, "apps/cli/src/index.ts");
const fixtures = fileURLToPath(
  new URL("../../../packages/adapters/test/fixtures/", import.meta.url),
);
const KEK_A = Buffer.alloc(32, 0x11).toString("base64");
const KEK_B = Buffer.alloc(32, 0x22).toString("base64");

function sandbox(): { dir: string; db: string; media: string } {
  const dir = mkdtempSync(join(tmpdir(), "latent-media-"));
  return { dir, db: join(dir, "store.sqlite"), media: join(dir, "media") };
}

function run(
  box: { db: string; media: string },
  args: string[],
  extra: Record<string, string> = {},
) {
  return spawnSync(process.execPath, ["--import", "tsx", cli, ...args], {
    cwd: root,
    env: {
      ...process.env,
      LATENT_DB_PATH: box.db,
      LATENT_MEDIA_DIR: box.media,
      LATENT_STORE_KEK: "",
      ...extra,
    },
    encoding: "utf8",
  });
}

function data<T>(stdout: string): T {
  const envelope = JSON.parse(stdout) as { ok: boolean; data: T };
  assert.equal(envelope.ok, true, stdout);
  return envelope.data;
}

function capturedId(stdout: string): string {
  return data<{ id: string }>(stdout).id;
}

function onlyBlob(media: string): string {
  const names = readdirSync(media).filter((name) => !name.includes(".tmp-"));
  assert.equal(names.length, 1, `expected one blob, saw ${names.join(", ")}`);
  return join(media, names[0]!);
}

function capture(box: { db: string; media: string }, extra: Record<string, string> = {}) {
  const captured = run(
    box,
    ["capture", "--kind", "voice", "--media", join(fixtures, "capture.wav")],
    { LATENT_WHISPER_BIN: join(fixtures, "fake-whisper.sh"), ...extra },
  );
  assert.equal(captured.status, 0, captured.stderr);
  return capturedId(captured.stdout);
}

test("#582 a captured voice note is sealed on disk when a store key is open", () => {
  const box = sandbox();
  try {
    const id = capture(box, { LATENT_STORE_KEK: KEK_A });
    const blob = onlyBlob(box.media);
    const stored = readFileSync(blob);
    const plaintext = readFileSync(join(fixtures, "capture.wav"));
    assert.equal(stored.subarray(0, 3).toString("utf8"), "v1:", "the blob is sealed");
    assert.equal(stored.includes(plaintext), false, "the original bytes are not on disk");

    const check = run(box, ["ops", "media-check", "--json"], {
      LATENT_STORE_KEK: KEK_A,
    });
    assert.equal(check.status, 0, check.stderr);
    const report = data<{
      ok: boolean;
      blobs: { plaintext_bytes: number | null; bytes: number }[];
      counts: { sealed: number; plaintext: number; unreadable: number };
    }>(check.stdout);
    assert.equal(report.ok, true);
    assert.deepEqual(report.counts, { sealed: 1, plaintext: 0, unreadable: 0 });
    assert.equal(
      report.blobs[0]?.plaintext_bytes,
      plaintext.length,
      "the envelope opens to the original bytes, not a base64 rendering of them",
    );
    assert.ok(
      (report.blobs[0]?.bytes ?? Infinity) < plaintext.length * 1.4 + 64,
      "the blob is one envelope, not base64-of-base64",
    );

    // Delete removes the sealed blob, not only the row.
    const deleted = run(box, ["memory", "delete", id, "--json"], {
      LATENT_STORE_KEK: KEK_A,
    });
    assert.equal(deleted.status, 0, deleted.stderr);
    assert.equal(existsSync(blob), false, "the sealed blob was removed");
  } finally {
    rmSync(box.dir, { recursive: true, force: true });
  }
});

test("#582 a blob sealed under another key is a typed refusal, not ciphertext", () => {
  const sealedBox = sandbox();
  const otherKeyBox = sandbox();
  try {
    capture(sealedBox, { LATENT_STORE_KEK: KEK_A });
    const blob = onlyBlob(sealedBox.media);
    const before = readFileSync(blob);
    // A fresh database opened under KEK_B still points at the same media
    // directory, so the refusal is about the blob, not about opening the store.
    const check = run(
      { db: otherKeyBox.db, media: sealedBox.media },
      ["ops", "media-check", "--json"],
      { LATENT_STORE_KEK: KEK_B },
    );
    assert.equal(check.status, 1);
    const report = data<{
      ok: boolean;
      blobs: { status: string; plaintext_bytes: number | null; error: string | null }[];
      counts: { sealed: number; plaintext: number; unreadable: number };
    }>(check.stdout);
    assert.equal(report.ok, false);
    assert.deepEqual(report.counts, { sealed: 0, plaintext: 0, unreadable: 1 });
    assert.equal(report.blobs[0]?.status, "unreadable");
    assert.equal(report.blobs[0]?.plaintext_bytes, null);
    assert.equal(report.blobs[0]?.error, "DECRYPT_FAILED");

    // A wrong-key blob is not legacy plaintext: the migration command must
    // refuse it, not seal it again under the second key.
    const refused = run(
      { db: otherKeyBox.db, media: sealedBox.media },
      ["ops", "encrypt-media", "--json"],
      { LATENT_STORE_KEK: KEK_B },
    );
    assert.equal(refused.status, 1);
    const refusedReport = data<{ migrated: number; already_sealed: number; failed: number }>(
      refused.stdout,
    );
    assert.equal(refusedReport.migrated, 0);
    assert.equal(refusedReport.already_sealed, 0);
    assert.equal(refusedReport.failed, 1);
    assert.deepEqual(readFileSync(blob), before, "the wrong-key blob was not rewritten");
  } finally {
    rmSync(sealedBox.dir, { recursive: true, force: true });
    rmSync(otherKeyBox.dir, { recursive: true, force: true });
  }
});

test("#686 a plaintext blob that starts with v1: is migrated, not counted as sealed", () => {
  const box = sandbox();
  try {
    // Both are plaintext: one is not base64 at all, the other is valid base64
    // but decodes to fewer bytes than a nonce and tag.
    const sources = ["v1: plaintext notes\n", "v1: aGVsbG8="];
    for (const [index, content] of sources.entries()) {
      const source = join(box.dir, `note-${String(index)}.txt`);
      writeFileSync(source, content);
      const captured = run(box, [
        "capture",
        `a versioned note ${String(index)}`,
        "--kind",
        "text",
        "--media",
        source,
        "--json",
      ]);
      assert.equal(captured.status, 0, captured.stderr);
    }
    const names = readdirSync(box.media).filter((name) => !name.includes(".tmp-"));
    assert.equal(names.length, 2, `expected two blobs, saw ${names.join(", ")}`);

    const audit = run(box, ["ops", "media-check", "--json"], {
      LATENT_STORE_KEK: KEK_A,
    });
    assert.equal(audit.status, 1);
    const report = data<{
      ok: boolean;
      blobs: { status: string; plaintext_bytes: number | null; error: string | null }[];
      counts: { sealed: number; plaintext: number; unreadable: number };
    }>(audit.stdout);
    assert.equal(report.ok, false);
    assert.deepEqual(report.counts, { sealed: 0, plaintext: 2, unreadable: 0 });
    assert.equal(
      report.blobs.every((blob) => blob.status === "plaintext" && blob.error === null),
      true,
    );

    const migrated = run(box, ["ops", "encrypt-media", "--json"], {
      LATENT_STORE_KEK: KEK_A,
    });
    assert.equal(migrated.status, 0, migrated.stderr);
    const migratedReport = data<{ migrated: number; already_sealed: number; failed: number }>(
      migrated.stdout,
    );
    assert.equal(migratedReport.migrated, 2);
    assert.equal(migratedReport.already_sealed, 0);
    assert.equal(migratedReport.failed, 0);
    const after = run(box, ["ops", "media-check", "--json"], {
      LATENT_STORE_KEK: KEK_A,
    });
    assert.equal(after.status, 0, after.stderr);
    assert.deepEqual(
      data<{ counts: { sealed: number; plaintext: number; unreadable: number } }>(after.stdout)
        .counts,
      { sealed: 2, plaintext: 0, unreadable: 0 },
    );
  } finally {
    rmSync(box.dir, { recursive: true, force: true });
  }
});

test("#686 a shape-valid envelope without a key is unreadable, not sealed", () => {
  const sealedBox = sandbox();
  const noKeyBox = sandbox();
  try {
    capture(sealedBox, { LATENT_STORE_KEK: KEK_A });
    const blob = onlyBlob(sealedBox.media);
    const before = readFileSync(blob);

    const check = run(
      { db: noKeyBox.db, media: sealedBox.media },
      ["ops", "media-check", "--json"],
    );
    assert.equal(check.status, 1);
    const report = data<{
      ok: boolean;
      blobs: { status: string; plaintext_bytes: number | null; error: string | null }[];
      counts: { sealed: number; plaintext: number; unreadable: number };
    }>(check.stdout);
    assert.equal(report.ok, false);
    assert.deepEqual(report.counts, { sealed: 0, plaintext: 0, unreadable: 1 });
    assert.equal(report.blobs[0]?.status, "unreadable");
    assert.equal(report.blobs[0]?.plaintext_bytes, null);
    assert.equal(report.blobs[0]?.error, "ENC_KEY_MISSING");

    const refused = run(
      { db: noKeyBox.db, media: sealedBox.media },
      ["ops", "encrypt-media", "--json"],
    );
    assert.equal(refused.status, 1);
    assert.match(refused.stderr, /ENC_KEY_MISSING/);
    assert.deepEqual(readFileSync(blob), before, "the no-key refusal left the blob unchanged");
  } finally {
    rmSync(sealedBox.dir, { recursive: true, force: true });
    rmSync(noKeyBox.dir, { recursive: true, force: true });
  }
});

test("#686 a corrupt shape-valid envelope is refused and left unchanged", () => {
  const box = sandbox();
  try {
    capture(box, { LATENT_STORE_KEK: KEK_A });
    const blob = onlyBlob(box.media);
    const genuine = readFileSync(blob);
    const decoded = Buffer.from(genuine.subarray(3).toString("utf8"), "base64");
    const last = decoded.length - 1;
    decoded[last] = (decoded[last] ?? 0) ^ 0xff;
    writeFileSync(blob, `v1:${decoded.toString("base64")}`);
    const tampered = readFileSync(blob);

    const audit = run(box, ["ops", "media-check", "--json"], {
      LATENT_STORE_KEK: KEK_A,
    });
    assert.equal(audit.status, 1);
    const report = data<{
      ok: boolean;
      blobs: { status: string; plaintext_bytes: number | null; error: string | null }[];
      counts: { sealed: number; plaintext: number; unreadable: number };
    }>(audit.stdout);
    assert.equal(report.ok, false);
    assert.deepEqual(report.counts, { sealed: 0, plaintext: 0, unreadable: 1 });
    assert.equal(report.blobs[0]?.status, "unreadable");
    assert.equal(report.blobs[0]?.plaintext_bytes, null);
    assert.equal(report.blobs[0]?.error, "DECRYPT_FAILED");

    const refused = run(box, ["ops", "encrypt-media", "--json"], {
      LATENT_STORE_KEK: KEK_A,
    });
    assert.equal(refused.status, 1);
    const refusedReport = data<{ migrated: number; already_sealed: number; failed: number }>(
      refused.stdout,
    );
    assert.equal(refusedReport.migrated, 0);
    assert.equal(refusedReport.already_sealed, 0);
    assert.equal(refusedReport.failed, 1);
    assert.deepEqual(readFileSync(blob), tampered, "the corrupt blob was not rewritten");
  } finally {
    rmSync(box.dir, { recursive: true, force: true });
  }
});

test("#582 plaintext blobs are reported and migrated explicitly", () => {
  const box = sandbox();
  try {
    capture(box);
    const blob = onlyBlob(box.media);
    const before = readFileSync(blob);
    assert.notEqual(before.subarray(0, 3).toString("utf8"), "v1:", "legacy blob is plaintext");

    const audit = run(box, ["ops", "media-check", "--json"]);
    assert.equal(audit.status, 1);
    const report = data<{
      ok: boolean;
      counts: { sealed: number; plaintext: number; unreadable: number };
    }>(audit.stdout);
    assert.equal(report.ok, false);
    assert.deepEqual(report.counts, { sealed: 0, plaintext: 1, unreadable: 0 });

    // No key: the migration refuses before touching the file.
    const refused = run(box, ["ops", "encrypt-media", "--json"]);
    assert.notEqual(refused.status, 0);
    assert.match(refused.stderr, /ENC_KEY_MISSING/);
    assert.deepEqual(readFileSync(blob), before);

    const dry = run(box, ["ops", "encrypt-media", "--dry-run", "--json"], {
      LATENT_STORE_KEK: KEK_A,
    });
    assert.equal(dry.status, 0, dry.stderr);
    assert.equal(data<{ migrated: number }>(dry.stdout).migrated, 1);
    assert.deepEqual(readFileSync(blob), before, "--dry-run wrote nothing");

    const migrated = run(box, ["ops", "encrypt-media", "--json"], {
      LATENT_STORE_KEK: KEK_A,
    });
    assert.equal(migrated.status, 0, migrated.stderr);
    const migratedReport = data<{ migrated: number; already_sealed: number }>(
      migrated.stdout,
    );
    assert.equal(migratedReport.migrated, 1);
    assert.equal(readFileSync(blob).subarray(0, 3).toString("utf8"), "v1:");

    const again = run(box, ["ops", "encrypt-media", "--json"], {
      LATENT_STORE_KEK: KEK_A,
    });
    assert.equal(again.status, 0, again.stderr);
    const againReport = data<{ migrated: number; already_sealed: number }>(again.stdout);
    assert.equal(againReport.migrated, 0);
    assert.equal(againReport.already_sealed, 1);

    const after = run(box, ["ops", "media-check", "--json"], {
      LATENT_STORE_KEK: KEK_A,
    });
    assert.equal(after.status, 0, after.stderr);
    assert.equal(
      data<{ ok: boolean }>(after.stdout).ok,
      true,
      "the migrated directory is clean",
    );
  } finally {
    // The fragment and its blob live in one sandbox; nothing outside it moves.
    rmSync(box.dir, { recursive: true, force: true });
  }
});

// A store opened with a key but no media directory is not an error: a user who
// never captured media should see an empty, clean report.
test("#582 media-check on an absent media directory is empty and ok", () => {
  const box = sandbox();
  try {
    const check = run(box, ["ops", "media-check", "--json"], {
      LATENT_STORE_KEK: KEK_A,
    });
    assert.equal(check.status, 0, check.stderr);
    const report = data<{
      ok: boolean;
      dir: string;
      counts: { sealed: number; plaintext: number; unreadable: number };
    }>(check.stdout);
    assert.equal(report.ok, true);
    assert.equal(report.dir, box.media);
    assert.deepEqual(report.counts, { sealed: 0, plaintext: 0, unreadable: 0 });
  } finally {
    rmSync(box.dir, { recursive: true, force: true });
  }
});

// The migration is a file rewrite, not a database write; a fragment still points
// at the same hash afterwards.
test("#582 migration keeps the fragment's media hash", () => {
  const box = sandbox();
  try {
    const id = capture(box);
    const row = (() => {
      const db = new DatabaseSync(box.db);
      try {
        const found = db.prepare("SELECT data FROM fragments WHERE id = ?").get(id) as {
          data: string;
        };
        return JSON.parse(found.data) as { media: string };
      } finally {
        db.close();
      }
    })();
    const migrated = run(box, ["ops", "encrypt-media", "--json"], {
      LATENT_STORE_KEK: KEK_A,
    });
    assert.equal(migrated.status, 0, migrated.stderr);
    const blob = onlyBlob(box.media);
    assert.ok(blob.includes(row.media), "the content-addressed name is unchanged");
  } finally {
    rmSync(box.dir, { recursive: true, force: true });
  }
});

test("#646 a retain without a key cannot replace an already sealed blob", () => {
  const box = sandbox();
  try {
    // First capture seals the content-addressed blob under KEK_A.
    capture(box, { LATENT_STORE_KEK: KEK_A });
    const blob = onlyBlob(box.media);
    const sealedBytes = readFileSync(blob);
    assert.equal(sealedBytes.subarray(0, 3).toString("utf8"), "v1:", "the first blob is sealed");

    // The same content and the same media directory, but a deployment that has
    // no key: the second store is a fresh database (a no-key process cannot even
    // open the sealed one — `ENC_KEY_MISSING`), and the target path is derived
    // from the content hash alone, so the sealed blob is already there.
    const plaintextBox = { db: join(box.dir, "plaintext.sqlite"), media: box.media };
    const again = capture(plaintextBox, { LATENT_STORE_KEK: "" });
    assert.equal(again.length > 0, true, "the second capture still succeeds");

    const after = readFileSync(blob);
    assert.deepEqual(
      after,
      sealedBytes,
      "sealing is monotonic: a no-key retain must not put plaintext where a sealed blob already is",
    );
    assert.equal(onlyBlob(box.media), blob, "still one blob, under the same name");

    // And the read side still sees a sealed blob, not a plaintext one.
    const check = run(box, ["ops", "media-check", "--json"], { LATENT_STORE_KEK: KEK_A });
    assert.equal(check.status, 0, check.stderr);
    const report = data<{ counts: { sealed: number; plaintext: number; unreadable: number } }>(
      check.stdout,
    );
    assert.equal(report.counts.sealed, 1, "the blob is still sealed");
    assert.equal(report.counts.plaintext, 0, "no plaintext blob appeared");
  } finally {
    rmSync(box.dir, { recursive: true, force: true });
  }
});
