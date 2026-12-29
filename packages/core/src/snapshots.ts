import { createHash } from "node:crypto";
import type { Source } from "./types.js";

export interface ContentSnapshot {
  hash: string;
  content: string;
  url: string;
  title?: string | null;
  fetched_at: string;
}

/**
 * A stored snapshot whose content no longer hashes to its own key (#174). This
 * is a refusal, not a warning: a brief that cites the hash would otherwise point
 * at text nobody can prove was what the source said.
 */
export class SnapshotIntegrityError extends Error {
  readonly code = "SNAPSHOT_HASH_MISMATCH";

  constructor(
    readonly hash: string,
    readonly actual: string,
  ) {
    super(
      `SNAPSHOT_HASH_MISMATCH: snapshot ${hash} does not hash to its content (sha256 ${actual})`,
    );
    this.name = "SnapshotIntegrityError";
  }
}

/**
 * A verified claim cites a snapshot the caller's resolver cannot produce
 * (#762). A missing snapshot is a refusal, not a skipped citation: the brief
 * would otherwise cite evidence whose text is not recoverable. The error names
 * both the claim and the hash so a caller can act on the gap.
 */
export class SnapshotNotFoundError extends Error {
  readonly code = "SNAPSHOT_NOT_FOUND";

  constructor(
    readonly claim_id: string,
    readonly hash: string,
  ) {
    super(
      `SNAPSHOT_NOT_FOUND: verified claim ${claim_id} cites snapshot ${hash}, which cannot be resolved`,
    );
    this.name = "SnapshotNotFoundError";
  }
}

export function hashContent(content: string): string {
  return createHash("sha256").update(content).digest("hex");
}

export function createSnapshot(input: {
  content: string;
  url: string;
  title?: string | null;
  fetched_at?: string;
}): ContentSnapshot {
  return {
    hash: hashContent(input.content),
    content: input.content,
    url: input.url,
    title: input.title ?? null,
    fetched_at: input.fetched_at ?? new Date().toISOString(),
  };
}

/**
 * A content-addressed store. The same content is stored once, whatever URL it
 * came from; a source points at the hash, not at a mutable page.
 */
export class SnapshotStore {
  readonly #items = new Map<string, ContentSnapshot>();

  put(snapshot: ContentSnapshot): ContentSnapshot {
    const existing = this.#items.get(snapshot.hash);
    if (existing) return existing;
    this.#items.set(snapshot.hash, snapshot);
    return snapshot;
  }

  get(hash: string): ContentSnapshot | null {
    return this.#items.get(hash) ?? null;
  }

  has(hash: string): boolean {
    return this.#items.has(hash);
  }

  get size(): number {
    return this.#items.size;
  }
}

export function withSnapshot(source: Source, snapshot: ContentSnapshot): Source {
  return { ...source, snapshot_hash: snapshot.hash };
}
