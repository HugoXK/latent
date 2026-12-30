import test from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  SnapshotIntegrityError,
  compileBrief,
  createSnapshot,
  hashContent,
} from "@latent/core";
import type { Claim, Idea } from "@latent/core";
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

const NOW = "2026-12-02T00:00:00.000Z";

function boundClaim(index: number, hash: string, url: string): Claim {
  return {
    id: `clm_expand000${index}`,
    text: `claim number ${index}`,
    status: "verified",
    confidence: 0.8,
    confidence_basis: "A",
    sources: [
      { kind: "paper", url, span: `the span for claim ${index}`, accessed_at: NOW, snapshot_hash: hash },
    ],
    schema_version: "1.0.0",
  };
}

test("every verified claim in a compiled brief resolves its snapshot", () => {
  const store = new Store();
  try {
    const contents = [
      "arsenic in drinking water: 12 ug/L",
      "lead in soil: 40 mg/kg",
      "cadmium in rice: 0.2 mg/kg",
    ];
    const snapshots = contents.map((content, index) =>
      createSnapshot({
        content,
        url: `https://example.org/source-${index}`,
        fetched_at: NOW,
      }),
    );
    for (const snapshot of snapshots) store.putSnapshot(snapshot);
    const claims = snapshots.map((snapshot, index) =>
      boundClaim(index + 1, snapshot.hash, snapshot.url),
    );

    const idea: Idea = {
      id: "idea_expand0001",
      version: 1,
      title: "soil biosensor",
      one_liner: "a soil biosensor for heavy metals",
      status: "viable",
      hypotheses: [
        {
          id: "hyp_1",
          variant: "conservative",
          statement: "use the community as a whole-cell sensor",
          confidence: 0.4,
          confidence_basis: "C",
        },
      ],
      assumptions: [],
      claims: claims.map((claim) => claim.id),
      open_questions: [],
      // `#158`: a stored viable row carries the gate-backed promotion record.
      promotion: {
        actor: { kind: "human", id: "fixture" },
        at: NOW,
        gate_ids: ["gate_snapshot_fixture"],
        mode: "gates",
      },
      schema_version: "1.0.0",
    };
    store.putIdea(idea, "local");
    store.putClaims(idea.id, claims, "local");

    const brief = compileBrief({ idea, claims, gates: [], now: NOW });
    assert.equal(brief.evidence.length, 3);

    const expanded = brief.evidence.map((claimId) => {
      const stored = store.listClaims(idea.id, "local").find((claim) => claim.id === claimId);
      assert.ok(stored, `claim ${claimId} must be readable back`);
      const source = stored.sources[0];
      assert.ok(source?.snapshot_hash, "a verified claim keeps its snapshot binding");
      const snapshot = store.getSnapshot(source.snapshot_hash);
      assert.ok(snapshot, `snapshot ${source.snapshot_hash} must resolve`);
      return snapshot;
    });
    assert.deepEqual(
      expanded.map((snapshot) => snapshot.content),
      contents,
    );
    for (const snapshot of expanded) {
      assert.equal(hashContent(snapshot.content), snapshot.hash);
    }
  } finally {
    store.close();
  }
});
