import test from "node:test";
import assert from "node:assert/strict";
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { randomBytes, randomUUID } from "node:crypto";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { Store, StoreCryptoError, hasSealedEnvelopeShape, loadKek, openBytes, sealBytes } from "../src/index.js";
import type { Fragment, Idea } from "@latent/core";

/**
 * `#168` — envelope encryption at rest. Every test uses a real SQLite file, a
 * real KEK and the public store API; nothing here mocks the cipher.
 */

const dir = mkdtempSync(join(tmpdir(), "latent-enc-"));
test.after(() => {
  rmSync(dir, { recursive: true, force: true });
  delete process.env.LATENT_STORE_KEK;
  delete process.env.LATENT_STORE_KEK_FILE;
});

const key1 = randomBytes(32);
const key2 = randomBytes(32);

function fragment(id: string, content: string): Fragment {
  return {
    id,
    captured_at: "2026-12-06T00:00:00.000Z",
    kind: "text",
    content,
    privacy: "private",
    schema_version: "1.0.0",
  };
}

function idea(id: string, title: string): Idea {
  return {
    id,
    version: 1,
    title,
    one_liner: title,
    status: "developed",
    hypotheses: [
      {
        id: `hyp_${id}`,
        variant: "conservative",
        statement: "s",
        confidence: 0.4,
        confidence_basis: "C",
      },
    ],
    assumptions: [],
    claims: [],
    schema_version: "1.0.0",
  };
}

function withEnvKey(key: Buffer): void {
  delete process.env.LATENT_STORE_KEK_FILE;
  process.env.LATENT_STORE_KEK = key.toString("base64");
}

function clearKeyEnv(): void {
  delete process.env.LATENT_STORE_KEK;
  delete process.env.LATENT_STORE_KEK_FILE;
}

function isCryptoError(code: string) {
  return (error: unknown): boolean =>
    error instanceof StoreCryptoError && error.code === code;
}

test("#582 the binary envelope round-trips arbitrary bytes and rejects a tamper", () => {
  const key = randomBytes(32);
  const original = randomBytes(4096);
  const sealed = sealBytes(key, original);
  assert.equal(sealed.startsWith("v1:"), true);
  assert.deepEqual(openBytes(key, sealed), original, "the original bytes survive the envelope");
  // One envelope, not base64-of-base64: a binary payload grows by the base64
  // expansion plus the 12-byte nonce and 16-byte tag, not by two expansions.
  assert.ok(
    Buffer.byteLength(sealed) < original.length * 1.4 + 64,
    `envelope grew from ${original.length} to ${Buffer.byteLength(sealed)} bytes`,
  );
  assert.throws(() => openBytes(randomBytes(32), sealed), isCryptoError("DECRYPT_FAILED"));
  const tampered = `${sealed.slice(0, -4)}AAAA`;
  assert.throws(() => openBytes(key, tampered), isCryptoError("DECRYPT_FAILED"));
});

test("#686 the envelope shape is stricter than the v1: prefix", () => {
  const key = randomBytes(32);
  const sealed = sealBytes(key, Buffer.from("notes"));
  assert.equal(hasSealedEnvelopeShape(sealed), true);
  assert.equal(hasSealedEnvelopeShape("v1: plaintext notes\n"), false);
  assert.equal(hasSealedEnvelopeShape("v1: aGVsbG8="), false, "fewer than the nonce and tag");
  assert.equal(hasSealedEnvelopeShape("v1: " + "A".repeat(39)), false, "not base64 quanta");
  assert.throws(
    () => openBytes(key, "v1: plaintext notes\n"),
    isCryptoError("DECRYPT_FAILED"),
  );
});

test("opening an encrypted store without a key throws ENC_KEY_MISSING", () => {
  const path = join(dir, "missing.sqlite");
  withEnvKey(key1);
  const store = new Store(path);
  store.putFragment(fragment("frg_enc0000001", "private text"), "local");
  store.close();
  clearKeyEnv();

  assert.throws(() => new Store(path), isCryptoError("ENC_KEY_MISSING"));
  assert.throws(() => new Store(path, { kek: null }), isCryptoError("ENC_KEY_MISSING"));
});

test("the marker is not in the database file, and reads are transparent", () => {
  const path = join(dir, "marker.sqlite");
  const marker = `LATENT_ENC_MARKER_${randomUUID()}`;
  withEnvKey(key1);
  const store = new Store(path);
  store.putFragment(fragment("frg_enc0000002", `fragment ${marker}`), "local");
  store.putIdea(idea("idea_enc000001", `idea ${marker}`), "local");
  store.appendEvent("idea.developed", "idea_enc000001", "local", { note: marker });
  store.close();

  const bytes = readFileSync(path, "latin1");
  assert.equal(bytes.split(marker).length - 1, 0, "plaintext marker leaked into the db file");

  const reopened = new Store(path);
  try {
    assert.equal(reopened.getFragment("frg_enc0000002", "local")?.content, `fragment ${marker}`);
    assert.equal(reopened.getIdea("idea_enc000001", "local")?.title, `idea ${marker}`);
    assert.deepEqual(reopened.listEvents("local").map((event) => event.data), [{ note: marker }]);
  } finally {
    reopened.close();
  }
  clearKeyEnv();
});

test("the wrong key does not open the database", () => {
  const path = join(dir, "wrong-key.sqlite");
  const store = new Store(path, { kek: key1 });
  store.putFragment(fragment("frg_enc0000003", "x"), "local");
  store.close();
  assert.throws(() => new Store(path, { kek: key2 }), isCryptoError("DECRYPT_FAILED"));
});

test("rotateKey re-wraps the DEK, keeps every row and bumps the version", () => {
  const path = join(dir, "rotate.sqlite");
  const store = new Store(path, { kek: key1 });
  store.putFragment(fragment("frg_enc0000004", "before"), "local");
  store.putIdea(idea("idea_enc000002", "before"), "local");
  const before = {
    fragments: store.counts("local").fragments,
    ideas: store.counts("local").ideas,
  };
  assert.equal(store.keyVersion(), 1);
  assert.equal(store.rotateKey(key2), 2);
  assert.equal(store.keyVersion(), 2);
  assert.deepEqual(store.counts("local"), { ...store.counts("local") });
  assert.equal(store.getFragment("frg_enc0000004", "local")?.content, "before");
  store.close();

  const reopened = new Store(path, { kek: key2 });
  try {
    assert.equal(reopened.keyVersion(), 2);
    assert.equal(reopened.getFragment("frg_enc0000004", "local")?.content, "before");
    assert.equal(reopened.getIdea("idea_enc000002", "local")?.title, "before");
    assert.deepEqual(
      { fragments: reopened.counts("local").fragments, ideas: reopened.counts("local").ideas },
      before,
    );
  } finally {
    reopened.close();
  }
  assert.throws(() => new Store(path, { kek: key1 }), isCryptoError("DECRYPT_FAILED"));
});

test("flipping one ciphertext byte throws DECRYPT_FAILED instead of a partial row", () => {
  const path = join(dir, "tamper.sqlite");
  const store = new Store(path, { kek: key1 });
  store.putFragment(fragment("frg_enc0000005", "tamper me"), "local");
  store.close();

  const db = new DatabaseSync(path);
  try {
    const row = db.prepare("SELECT data FROM fragments WHERE id = ?").get("frg_enc0000005") as {
      data: string;
    };
    assert.equal(row.data.startsWith("v1:"), true);
    const index = row.data.length - 6;
    const replacement = row.data[index] === "A" ? "B" : "A";
    const flipped = row.data.slice(0, index) + replacement + row.data.slice(index + 1);
    db.prepare("UPDATE fragments SET data = ? WHERE id = ?").run(flipped, "frg_enc0000005");
  } finally {
    db.close();
  }

  const reopened = new Store(path, { kek: key1 });
  try {
    assert.throws(
      () => reopened.getFragment("frg_enc0000005", "local"),
      isCryptoError("DECRYPT_FAILED"),
    );
  } finally {
    reopened.close();
  }
});

test("the KEK file must be 0600 and 32 bytes", () => {
  const path = join(dir, "kek-file.sqlite");
  const kekFile = join(dir, "kek");
  const base64 = key1.toString("base64");
  writeFileSync(kekFile, `${base64}\n`, { mode: 0o600 });
  delete process.env.LATENT_STORE_KEK;
  process.env.LATENT_STORE_KEK_FILE = kekFile;
  const store = new Store(path);
  store.putFragment(fragment("frg_enc0000006", "from file"), "local");
  store.close();
  assert.equal(loadKek(process.env)?.length, 32);

  chmodSync(kekFile, 0o644);
  assert.throws(() => new Store(path), isCryptoError("ENC_KEY_INVALID"));
  clearKeyEnv();

  assert.throws(
    () => new Store(join(dir, "short.sqlite"), { kek: Buffer.alloc(16) }),
    isCryptoError("ENC_KEY_INVALID"),
  );
});

test("a plaintext database stays readable, and new writes are sealed", () => {
  const path = join(dir, "legacy.sqlite");
  const oldMarker = `LATENT_OLD_MARKER_${randomUUID()}`;
  const newMarker = `LATENT_NEW_MARKER_${randomUUID()}`;
  const plaintext = new Store(path, { kek: null });
  plaintext.putFragment(fragment("frg_enc0000007", oldMarker), "local");
  plaintext.close();

  const encrypted = new Store(path, { kek: key1 });
  try {
    assert.equal(encrypted.getFragment("frg_enc0000007", "local")?.content, oldMarker);
    encrypted.putFragment(fragment("frg_enc0000008", newMarker), "local");
  } finally {
    encrypted.close();
  }

  const bytes = readFileSync(path, "latin1");
  assert.equal(bytes.split(oldMarker).length - 1, 1, "the old plaintext row is still there");
  assert.equal(bytes.split(newMarker).length - 1, 0, "the new row must be sealed");
});

test("the outbox copy of an event is sealed, and drainOutbox opens it", () => {
  const path = join(dir, "outbox.sqlite");
  const marker = `LATENT_OUTBOX_MARKER_${randomUUID()}`;
  const store = new Store(path, { kek: key1 });
  const eventId = store.appendEvent("idea.developed", "idea_outbox0001", "local", { note: marker });
  store.enqueueOutbox(eventId, "idea.developed", "idea_outbox0001", { note: marker });
  store.close();

  const raw = new DatabaseSync(path);
  try {
    const row = raw.prepare("SELECT payload FROM outbox WHERE id = ?").get(eventId) as {
      payload: string;
    };
    assert.equal(row.payload.startsWith("v1:"), true, "the outbox payload is not sealed");
    assert.equal(row.payload.includes(marker), false, "the outbox payload is plaintext");
  } finally {
    raw.close();
  }
  assert.equal(
    readFileSync(path, "latin1").includes(marker),
    false,
    "the marker leaked into the copied database file",
  );

  const reopened = new Store(path, { kek: key1 });
  try {
    assert.deepEqual(reopened.drainOutbox()[0]?.payload, { note: marker });
  } finally {
    reopened.close();
  }
});

test("deleting the keyring row refuses to open instead of downgrading to plaintext", () => {
  const path = join(dir, "no-keyring.sqlite");
  const store = new Store(path, { kek: key1 });
  store.putFragment(fragment("frg_enc0000007", "sealed content"), "local");
  store.close();

  const raw = new DatabaseSync(path);
  try {
    raw.exec("DELETE FROM keyring");
  } finally {
    raw.close();
  }

  assert.throws(() => new Store(path, { kek: null }), isCryptoError("DECRYPT_FAILED"));
  assert.throws(() => new Store(path, { kek: key1 }), isCryptoError("DECRYPT_FAILED"));

  // Neither failed open wrote a plaintext fragment, and the sealed row is intact.
  const after = new DatabaseSync(path);
  try {
    const row = after.prepare("SELECT data FROM fragments WHERE id = ?").get("frg_enc0000007") as {
      data: string;
    };
    assert.equal(row.data.startsWith("v1:"), true, "the sealed row was rewritten plaintext");
    const count = after.prepare("SELECT COUNT(*) AS n FROM fragments").get() as { n: number };
    assert.equal(count.n, 1, "a failed open appended a fragment");
  } finally {
    after.close();
  }
});
