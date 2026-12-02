import test from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { SnapshotIntegrityError, createSnapshot, hashContent } from "@latent/core";
import { Store } from "../src/index.js";

// #174: `SnapshotStore` lived in a Map, so a claim's `snapshot_hash` pointed at
// nothing after a restart, and nothing re-checked that the stored text still
// hashed to the hash the claim cites.

test("a snapshot survives a store reopen", () => {
  const dir = mkdtempSync(join(tmpdir(), "latent-174-"));
  const path = join(dir, "snapshots.sqlite");
  try {
    const snapshot = createSnapshot({
      content: "arsenic in drinking water: 12 ug/L",
      url: "https://example.org/arsenic",
      title: "Field measurements",
      fetched_at: "2026-12-01T10:00:00.000Z",
    });
    const first = new Store(path);
    first.putSnapshot(snapshot);
    first.close();

    const second = new Store(path);
    try {
      const read = second.getSnapshot(snapshot.hash);
      assert.ok(read, "the snapshot must still be there after a reopen");
      assert.equal(read.content, snapshot.content);
      assert.equal(read.url, snapshot.url);
      assert.equal(read.title, "Field measurements");
      assert.equal(read.fetched_at, "2026-12-01T10:00:00.000Z");
      assert.deepEqual(second.listSnapshotHashes(), [snapshot.hash]);
    } finally {
      second.close();
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a snapshot whose content does not match its hash is refused", () => {
  const dir = mkdtempSync(join(tmpdir(), "latent-174-"));
  const path = join(dir, "tampered.sqlite");
  try {
    const store = new Store(path);
    const hash = hashContent("the original text");
    store.putSnapshot(createSnapshot({ content: "the original text", url: "https://example.org/a" }));
    store.close();

    // Someone edits the body without re-addressing the row.
    const raw = new DatabaseSync(path);
    raw.prepare("UPDATE snapshots SET content = ? WHERE hash = ?").run(
      "rewritten after the fact",
      hash,
    );
    raw.close();

    const reopened = new Store(path);
    try {
      assert.throws(
        () => reopened.getSnapshot(hash),
        (error: unknown) => {
          assert.ok(error instanceof SnapshotIntegrityError);
          assert.equal(error.code, "SNAPSHOT_HASH_MISMATCH");
          assert.equal(error.hash, hash);
          assert.equal(error.actual, hashContent("rewritten after the fact"));
          return true;
        },
        "a row that stops hashing to its key must not be returned",
      );
      assert.deepEqual(reopened.listSnapshotHashes(), [hash], "the row is still listed");
    } finally {
      reopened.close();
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("putSnapshot is content addressed and keeps the first row", () => {
  const store = new Store();
  try {
    const snapshot = createSnapshot({
      content: "same bytes",
      url: "https://example.org/one",
      fetched_at: "2026-12-01T10:00:00.000Z",
    });
    const stored = store.putSnapshot(snapshot);
    assert.equal(stored.hash, snapshot.hash);
    const again = store.putSnapshot({
      ...snapshot,
      url: "https://example.org/two",
      fetched_at: "2026-12-02T10:00:00.000Z",
    });
    assert.equal(again.url, "https://example.org/one", "the same content stays one row");
    assert.equal(store.listSnapshotHashes().length, 1);
  } finally {
    store.close();
  }
});

test("listSnapshotHashes is oldest first and getSnapshot returns null for an unknown hash", () => {
  const store = new Store();
  try {
    const older = createSnapshot({
      content: "older",
      url: "https://example.org/older",
      fetched_at: "2026-11-01T10:00:00.000Z",
    });
    const newer = createSnapshot({
      content: "newer",
      url: "https://example.org/newer",
      fetched_at: "2026-12-01T10:00:00.000Z",
    });
    store.putSnapshot(newer);
    store.putSnapshot(older);
    assert.deepEqual(store.listSnapshotHashes(), [older.hash, newer.hash]);
    assert.equal(store.getSnapshot(hashContent("never stored")), null);
  } finally {
    store.close();
  }
});

test("a snapshot without a title reads back with a null title", () => {
  const store = new Store();
  try {
    const snapshot = createSnapshot({ content: "no title", url: "https://example.org/x" });
    store.putSnapshot(snapshot);
    const read = store.getSnapshot(snapshot.hash);
    assert.equal(read?.title, null);
  } finally {
    store.close();
  }
});
