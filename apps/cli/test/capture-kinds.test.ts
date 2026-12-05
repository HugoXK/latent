import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { DatabaseSync } from "node:sqlite";

const root = fileURLToPath(new URL("../../..", import.meta.url));
const cli = join(root, "apps/cli/src/index.ts");
const dbPath = join(tmpdir(), `latent-kinds-${process.pid}-${Date.now()}.sqlite`);
const mediaDir = join(tmpdir(), `latent-media-${process.pid}-${Date.now()}`);

function run(args: string[], extra: Record<string, string> = {}) {
  return spawnSync(process.execPath, ["--import", "tsx", cli, ...args], {
    cwd: root,
    env: { ...process.env, LATENT_DB_PATH: dbPath, LATENT_MEDIA_DIR: mediaDir, ...extra },
    encoding: "utf8",
  });
}

function data<T>(stdout: string): T {
  const envelope = JSON.parse(stdout) as { ok: boolean; data: T };
  assert.equal(envelope.ok, true, stdout);
  return envelope.data;
}

function fragment(id: string): {
  kind: string;
  media: string | null;
  language: string | null;
  source: string | null;
  privacy: string;
  content: string;
} {
  const db = new DatabaseSync(dbPath);
  try {
    const row = db
      .prepare("SELECT data FROM fragments WHERE id = ?")
      .get(id) as { data: string };
    return JSON.parse(row.data) as never;
  } finally {
    db.close();
  }
}

function cleanup(): void {
  for (const path of [dbPath, `${dbPath}-wal`, `${dbPath}-shm`]) {
    if (existsSync(path)) rmSync(path, { force: true });
  }
}

// #190 A1: a link capture keeps its URL as `source` and its kind as `link`.
// Voice and image need the local transcriber (B) and are covered there.
test("CLI: capture --kind link keeps the kind and the URL", () => {
  try {
    const captured = run([
      "capture",
      "the iGEM registry page",
      "--kind",
      "link",
      "--source",
      "https://registry.igem.org/parts",
      "--privacy",
      "team",
      "--language",
      "en",
    ]);
    assert.equal(captured.status, 0, captured.stderr);
    const { id } = data<{ id: string }>(captured.stdout);
    const row = fragment(id);
    assert.equal(row.kind, "link");
    assert.equal(row.source, "https://registry.igem.org/parts");
    assert.equal(row.privacy, "team");
    assert.equal(row.language, "en");
    assert.equal(row.media ?? null, null);
  } finally {
    cleanup();
  }
});

// #190 A1 regression: no flags is still a private text fragment from the CLI.
test("CLI: capture without flags stays text, private and cli", () => {
  try {
    const captured = run(["capture", "hello"]);
    assert.equal(captured.status, 0, captured.stderr);
    const { id } = data<{ id: string }>(captured.stdout);
    const row = fragment(id);
    assert.equal(row.kind, "text");
    assert.equal(row.privacy, "private");
    assert.equal(row.source, "cli");
  } finally {
    cleanup();
  }
});

// #190 C: an unknown kind is refused by name and writes nothing.
test("CLI: capture --kind bogus exits non-zero and writes no fragment", () => {
  try {
    const refused = run(["capture", "hi", "--kind", "bogus"]);
    assert.notEqual(refused.status, 0);
    assert.match(refused.stderr, /INVALID_KIND|kind must be one of/);
    const db = new DatabaseSync(dbPath);
    try {
      const { n } = db.prepare("SELECT COUNT(*) AS n FROM fragments").get() as {
        n: number;
      };
      assert.equal(n, 0);
    } finally {
      db.close();
    }
  } finally {
    cleanup();
  }
});

// #190 A1/B2: a voice capture transcribes the file locally, records the sha256
// of the media rather than the operator's path, and names the transcribing
// binary and version in `source`.
test("CLI: capture --kind voice transcribes, hashes the media and names the model", () => {
  const fixtures = fileURLToPath(new URL("../../../packages/adapters/test/fixtures/", import.meta.url));
  try {
    const captured = run(
      ["capture", "--kind", "voice", "--media", `${fixtures}capture.wav`],
      { LATENT_WHISPER_BIN: `${fixtures}fake-whisper.sh` },
    );
    assert.equal(captured.status, 0, captured.stderr);
    const { id } = data<{ id: string }>(captured.stdout);
    const row = fragment(id);
    assert.equal(row.kind, "voice");
    assert.equal(row.content, "a soil biosensor needs a readout");
    assert.match(row.media ?? "", /^[0-9a-f]{64}$/);
    assert.equal(row.language, "en");
    assert.equal(row.source, "transcript:fake-whisper.sh@1.7.4-fake");
  } finally {
    cleanup();
  }
});

// #190 C1: no binary means no fragment. The store is checked, not just the exit
// code, because a refused capture that still wrote would be the silent downgrade.
test("CLI: capture --kind voice without a binary refuses and writes nothing", () => {
  const fixtures = fileURLToPath(new URL("../../../packages/adapters/test/fixtures/", import.meta.url));
  try {
    const refused = run(
      ["capture", "--kind", "voice", "--media", `${fixtures}capture.wav`],
      { LATENT_WHISPER_BIN: "" },
    );
    assert.notEqual(refused.status, 0);
    assert.match(refused.stderr, /^error: TRANSCRIBER_UNAVAILABLE/);
    const db = new DatabaseSync(dbPath);
    try {
      const { n } = db.prepare("SELECT COUNT(*) AS n FROM fragments").get() as {
        n: number;
      };
      assert.equal(n, 0);
    } finally {
      db.close();
    }
  } finally {
    cleanup();
  }
});

// #190 C2: a missing file is MEDIA_UNREADABLE before any subprocess, and the
// capture writes nothing.
test("CLI: capture --media with a missing file refuses and writes nothing", () => {
  try {
    const refused = run(["capture", "--kind", "voice", "--media", "/nonexistent/absent.wav"], {
      LATENT_WHISPER_BIN: "/nonexistent/fake-whisper.sh",
    });
    assert.notEqual(refused.status, 0);
    assert.match(refused.stderr, /^error: MEDIA_UNREADABLE/);
    const db = new DatabaseSync(dbPath);
    try {
      const { n } = db.prepare("SELECT COUNT(*) AS n FROM fragments").get() as {
        n: number;
      };
      assert.equal(n, 0);
    } finally {
      db.close();
    }
  } finally {
    cleanup();
  }
});

// #190 A1/B1: an image capture goes through OCR, not through whisper, and its
// provenance names the OCR binary.
test("CLI: capture --kind image reads the text with OCR and names the model", () => {
  const fixtures = fileURLToPath(new URL("../../../packages/adapters/test/fixtures/", import.meta.url));
  try {
    const captured = run(
      ["capture", "--kind", "image", "--media", `${fixtures}capture.png`],
      { LATENT_TESSERACT_BIN: `${fixtures}fake-tesseract.sh` },
    );
    assert.equal(captured.status, 0, captured.stderr);
    const { id } = data<{ id: string }>(captured.stdout);
    const row = fragment(id);
    assert.equal(row.kind, "image");
    assert.equal(row.content, "a soil biosensor sketch");
    assert.match(row.media ?? "", /^[0-9a-f]{64}$/);
    assert.equal(row.source, "transcript:fake-tesseract.sh@5.4.1-fake");
  } finally {
    cleanup();
  }
});

// #190 D1: an explicit privacy is kept, and an unknown one is refused rather
// than narrowed to `private`.
test("CLI: capture --privacy team is kept and an unknown privacy refuses", () => {
  try {
    const team = run(["capture", "shared note", "--privacy", "team"]);
    assert.equal(team.status, 0, team.stderr);
    const { id } = data<{ id: string }>(team.stdout);
    assert.equal(fragment(id).privacy, "team");

    const refused = run(["capture", "hi", "--privacy", "secret"]);
    assert.notEqual(refused.status, 0);
    assert.match(refused.stderr, /^error: INVALID_PRIVACY/);
    const db = new DatabaseSync(dbPath);
    try {
      const { n } = db.prepare("SELECT COUNT(*) AS n FROM fragments").get() as {
        n: number;
      };
      assert.equal(n, 1);
    } finally {
      db.close();
    }
  } finally {
    cleanup();
  }
});

// #190 E1/E2 and D2: media is content-addressed under LATENT_MEDIA_DIR, the
// same file twice is one blob, the original is kept until the fragment is
// deleted, and neither stdout carries the path or the transcript.
test("CLI: media is stored by hash, deduped and removed with the fragment", () => {
  const fixtures = fileURLToPath(new URL("../../../packages/adapters/test/fixtures/", import.meta.url));
  const wav = `${fixtures}capture.wav`;
  const dir = mkdtempSync(join(tmpdir(), "latent-media-case-"));
  try {
    const first = run(["capture", "--kind", "voice", "--media", wav], {
      LATENT_WHISPER_BIN: `${fixtures}fake-whisper.sh`,
      LATENT_MEDIA_DIR: dir,
    });
    assert.equal(first.status, 0, first.stderr);
    const { id } = data<{ id: string }>(first.stdout);
    const row = fragment(id);
    assert.match(row.media ?? "", /^[0-9a-f]{64}$/);
    assert.ok(existsSync(join(dir, `${row.media}.wav`)), "the original is kept");
    // D2: the path and the transcript are not printed.
    assert.ok(!first.stdout.includes(wav));
    assert.ok(!first.stdout.includes("a soil biosensor needs a readout"));
    assert.ok(!first.stderr.includes(wav));

    const second = run(["capture", "--kind", "voice", "--media", wav], {
      LATENT_WHISPER_BIN: `${fixtures}fake-whisper.sh`,
      LATENT_MEDIA_DIR: dir,
    });
    assert.equal(second.status, 0, second.stderr);
    assert.equal(readdirSync(dir).length, 1, "same content, one blob");

    const deleted = run(["memory", "delete", id], { LATENT_MEDIA_DIR: dir });
    assert.equal(deleted.status, 0, deleted.stderr);
    assert.equal(data<{ media: string }>(deleted.stdout).media, "removed 16");
    assert.ok(!existsSync(join(dir, `${row.media}.wav`)), "the blob is gone");

    const db = new DatabaseSync(dbPath);
    try {
      const { deleted_at } = db
        .prepare("SELECT deleted_at FROM fragments WHERE id = ?")
        .get(id) as { deleted_at: string | null };
      assert.notEqual(deleted_at, null);
    } finally {
      db.close();
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
    cleanup();
  }
});
