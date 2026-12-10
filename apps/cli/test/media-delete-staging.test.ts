import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { copyFileSync, existsSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { fileURLToPath } from "node:url";

/**
 * `#615` — a migration staging file must never be the file `memory delete` erases.
 *
 * `ops encrypt-media` stages a blob as `<blob>.tmp-<pid>`, and `retainedMedia`
 * resolves a media hash with a `<sha256>.` prefix test, which that staging name
 * satisfies. During the migration the delete can then remove the half-written
 * temp, leave the real blob at rest, and report the media as removed.
 */

const root = fileURLToPath(new URL("../../..", import.meta.url));
const cli = join(root, "apps/cli/src/index.ts");
const fixtures = fileURLToPath(
  new URL("../../../packages/adapters/test/fixtures/", import.meta.url),
);
const KEK = Buffer.alloc(32, 0x11).toString("base64");

function sandbox(): { dir: string; db: string; media: string } {
  const dir = mkdtempSync(join(tmpdir(), "latent-media-delete-"));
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

/** Capture a voice note under an open key; return the fragment id and its sealed blob. */
function capture(box: { db: string; media: string }): { id: string; blob: string } {
  const captured = run(
    box,
    ["capture", "--kind", "voice", "--media", join(fixtures, "capture.wav")],
    { LATENT_STORE_KEK: KEK, LATENT_WHISPER_BIN: join(fixtures, "fake-whisper.sh") },
  );
  assert.equal(captured.status, 0, captured.stderr);
  const names = readdirSync(box.media).filter((name) => !name.startsWith(".tmp-"));
  assert.equal(names.length, 1, `expected one blob, saw ${names.join(", ")}`);
  return { id: data<{ id: string }>(captured.stdout).id, blob: join(box.media, names[0]!) };
}

test("#615 a staging file alone is not the blob a delete resolves", () => {
  const box = sandbox();
  try {
    const { id, blob } = capture(box);
    // The blob is gone, and the only remaining entry is a temp an interrupted
    // `ops encrypt-media` left behind: a leading-dot name that repeats the
    // blob it was sealing. Removing the blob first makes this the only
    // candidate, so readdir order cannot hide the bug.
    rmSync(blob);
    const staging = join(box.media, `.tmp-4242-${basename(blob)}`);
    writeFileSync(staging, "half-written envelope");

    const deleted = run(box, ["memory", "delete", id, "--json"], {
      LATENT_STORE_KEK: KEK,
    });
    assert.equal(deleted.status, 0, deleted.stderr);
    assert.equal(
      existsSync(staging),
      true,
      "an in-flight staging file was erased in place of the blob",
    );
    assert.equal(
      (data<{ media?: string }>(deleted.stdout) as { media?: string }).media,
      undefined,
      "the delete claimed to have removed media it never touched",
    );
  } finally {
    rmSync(box.dir, { recursive: true, force: true });
  }
});

test("#615 a blob and its staging file in one directory resolve to the blob", () => {
  const box = sandbox();
  try {
    const { id, blob } = capture(box);
    const staging = `${blob}.tmp-4242`;
    writeFileSync(staging, "half-written envelope");

    const deleted = run(box, ["memory", "delete", id, "--json"], {
      LATENT_STORE_KEK: KEK,
    });
    assert.equal(deleted.status, 0, deleted.stderr);
    assert.equal(existsSync(blob), false, "the blob is the file delete resolves and erases");
    assert.equal(
      existsSync(staging),
      true,
      "the staging file belongs to the migration, not to the delete",
    );
    assert.match(
      String(data<{ media?: string }>(deleted.stdout).media ?? ""),
      /^removed \d+$/,
      "the report names a removal that happened",
    );
  } finally {
    rmSync(box.dir, { recursive: true, force: true });
  }
});

test("#615 a blob whose own extension is .tmp-<n> is not staging", () => {
  const box = sandbox();
  try {
    // `extname("voice.tmp-9")` is `.tmp-9`, so a caller can mint a real blob
    // named `<sha256>.tmp-9`. Only a *leading* `.tmp-` is a staging file: if
    // the readers test the substring instead, this blob is invisible to
    // `memory delete` (file stays at rest, delete reports success), to
    // `ops media-check` (`blobs: []`) and to `ops encrypt-media --dry-run`
    // (`migrated: 0`). The staging half is the second test below.
    const named = join(box.dir, "voice.tmp-9");
    copyFileSync(join(fixtures, "capture.wav"), named);
    const captured = run(
      box,
      ["capture", "--kind", "text", "--media", named, "a note beside a recording"],
      { LATENT_STORE_KEK: KEK },
    );
    assert.equal(captured.status, 0, captured.stderr);
    const id = data<{ id: string }>(captured.stdout).id;
    const names = readdirSync(box.media);
    assert.equal(names.length, 1, `expected one blob, saw ${names.join(", ")}`);
    assert.match(
      names[0]!,
      /^[0-9a-f]{64}\.tmp-9$/,
      "the blob keeps the caller's extension after the content hash",
    );

    // The blob is sealed under the open key: `media-check` must see the file at
    // all (before the fix it reported `blobs: []`), and the migration dry run
    // must count it as already sealed rather than as absent.
    const checked = run(box, ["ops", "media-check", "--json"], { LATENT_STORE_KEK: KEK });
    assert.equal(checked.status, 0, checked.stderr);
    const report = data<{
      blobs: Array<{ name: string; status: string }>;
      counts: { sealed: number; plaintext: number; unreadable: number };
    }>(checked.stdout);
    assert.equal(
      report.blobs.some(
        (blob) => blob.name === names[0] && blob.status === "sealed",
      ),
      true,
      "a blob whose extension is .tmp-<n> is not a staging file and must be reported",
    );
    assert.equal(report.counts.sealed, 1, JSON.stringify(report.counts));

    const dry = run(box, ["ops", "encrypt-media", "--dry-run", "--json"], {
      LATENT_STORE_KEK: KEK,
    });
    assert.equal(dry.status, 0, dry.stderr);
    assert.equal(
      data<{ already_sealed: number }>(dry.stdout).already_sealed,
      1,
      "the dry run must count this blob, not treat it as staging",
    );

    const deleted = run(box, ["memory", "delete", id, "--json"], { LATENT_STORE_KEK: KEK });
    assert.equal(deleted.status, 0, deleted.stderr);
    assert.equal(existsSync(join(box.media, names[0]!)), false, "the blob is gone from disk");
    assert.match(
      String(data<{ media?: string }>(deleted.stdout).media ?? ""),
      /^removed \d+$/,
      "the delete names the removal it performed",
    );
  } finally {
    rmSync(box.dir, { recursive: true, force: true });
  }
});
