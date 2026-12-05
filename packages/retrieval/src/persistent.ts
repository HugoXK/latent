import { DatabaseSync } from "node:sqlite";
import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { hashContent } from "@latent/core";
import type { SearchHit } from "@latent/core";
import { LocalRetrievalIndex } from "./index.js";
import type {
  LocalRetrievalIndexOptions,
  RetrievalDocument,
  RetrievalHit,
  RetrievalQuery,
} from "./index.js";
import type { Bm25Options } from "./bm25.js";
import type { EmbeddingProvider } from "./embeddings.js";
import { tokenize } from "./tokenize.js";

/**
 * The index format this build writes (#171). A stored index whose
 * `format_version` differs is rebuilt rather than half-read: the rows are a
 * cache of an embedding, and an embedding cannot be migrated in place.
 */
export const FORMAT_VERSION = 1;

/** The stored index cannot be trusted; `open({ repair: "rebuild" })` recovers. */
export class IndexCorruptError extends Error {
  constructor(
    message: string,
    readonly path: string,
  ) {
    super(message);
    this.name = "IndexCorruptError";
  }
}

/** This build cannot open the file at all (no FTS5, unreadable database). */
export class IndexUnavailableError extends Error {
  constructor(
    message: string,
    readonly path: string,
  ) {
    super(message);
    this.name = "IndexUnavailableError";
  }
}

export interface PersistentIndexStats {
  documents: number;
  vectors: number;
  formatVersion: number;
  ftsRows: number;
}

export interface PersistentRetrievalIndexOptions {
  /** SQLite file for the index; its directory is created if missing. */
  path: string;
  embedding?: EmbeddingProvider;
  /** If given, a stored index built for another version is rebuilt on open. */
  expectedSchemaVersion?: number;
  /**
   * What `open()` does when the file is corrupt *in a recoverable way* (a
   * dropped FTS table, a bad `format_version`). `throw` is the default: a
   * caller that gets an index back must not be able to mistake an empty one for
   * a healthy one. `rebuild` re-derives everything from `retrieval_documents`.
   */
  repair?: "throw" | "rebuild";
  bm25?: Bm25Options;
  candidateLimit?: number;
  minScore?: number;
}

interface DocumentRow {
  id: string;
  title: string;
  text: string;
  url: string;
  metadata: string;
  snapshot_hash: string | null;
  doc_hash: string;
}

const SCHEMA = `
CREATE TABLE IF NOT EXISTS retrieval_documents (
  id TEXT PRIMARY KEY,
  title TEXT NOT NULL,
  text TEXT NOT NULL,
  url TEXT NOT NULL,
  metadata TEXT NOT NULL,
  snapshot_hash TEXT,
  doc_hash TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS retrieval_vectors (
  id TEXT PRIMARY KEY REFERENCES retrieval_documents(id) ON DELETE CASCADE,
  vector TEXT NOT NULL,
  dimension INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS retrieval_meta (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
);
`;

const FTS_SCHEMA = `
CREATE VIRTUAL TABLE IF NOT EXISTS retrieval_fts USING fts5(
  id UNINDEXED,
  title,
  text,
  tokenize = 'unicode61'
);
`;

/** A stable digest of the fields an embedding depends on. */
function docHash(document: RetrievalDocument): string {
  return hashContent(
    JSON.stringify({
      title: document.title,
      text: document.text,
      url: document.url,
      metadata: document.metadata,
    }),
  );
}

function embeddingText(document: RetrievalDocument): string {
  return `${document.title}\n${document.text}`;
}

function fromRow(row: DocumentRow): RetrievalDocument {
  const metadata = JSON.parse(row.metadata) as RetrievalDocument["metadata"];
  const document: RetrievalDocument = {
    id: row.id,
    title: row.title,
    text: row.text,
    url: row.url,
    metadata,
  };
  if (row.snapshot_hash) document.snapshot_hash = row.snapshot_hash;
  return document;
}

/**
 * A retrieval index that survives the process (#171).
 *
 * Documents, their vectors and an FTS5 candidate table live in one SQLite file;
 * `open()` re-reads them without embedding anything, `upsert`/`delete` embed
 * only what changed, and `search` ranks through the same `LocalRetrievalIndex`
 * as the in-memory build, so the ranking is not reimplemented here.
 *
 * The file is separate from `packages/store`'s product database on purpose (ADR
 * 0053): retrieval does not depend on the product store, and this format can be
 * rebuilt without a product migration.
 */
export class PersistentRetrievalIndex {
  readonly #db: DatabaseSync;
  readonly #path: string;
  readonly #embedding: EmbeddingProvider;
  readonly #options: PersistentRetrievalIndexOptions;
  #inner: LocalRetrievalIndex | null = null;
  #documents: RetrievalDocument[] = [];
  #vectors: Map<string, number[]> = new Map();

  private constructor(options: PersistentRetrievalIndexOptions, db: DatabaseSync) {
    this.#options = options;
    this.#path = options.path;
    this.#db = db;
    this.#embedding = options.embedding ?? new (class {
      readonly name = "none";
      async embed(): Promise<number[][]> {
        throw new IndexUnavailableError(
          "a persistent index needs an embedding provider to write",
          options.path,
        );
      }
    })();
  }

  /**
   * `open` is async because a recoverable file may need a rebuild, and a rebuild
   * needs embeddings. It is the only async entry point besides `upsert`,
   * `rebuild` and `search`; identity/version checks that need no embedding are
   * still synchronous inside it.
   */
  static async open(
    options: PersistentRetrievalIndexOptions,
  ): Promise<PersistentRetrievalIndex> {
    mkdirSync(dirname(options.path), { recursive: true });
    const db = new DatabaseSync(options.path);
    try {
      db.exec("PRAGMA journal_mode = WAL");
      db.exec("PRAGMA foreign_keys = ON");
      const integrity = db.prepare("PRAGMA integrity_check").get() as
        | { integrity_check?: string }
        | undefined;
      if (integrity?.integrity_check && integrity.integrity_check !== "ok") {
        throw new IndexCorruptError(
          `integrity_check: ${integrity.integrity_check}`,
          options.path,
        );
      }
      const index = new PersistentRetrievalIndex(options, db);
      index.#ensureSchema();
      await index.#load(options.repair ?? "throw");
      return index;
    } catch (error) {
      db.close();
      throw error;
    }
  }

  #ensureSchema(): void {
    try {
      this.#db.exec(SCHEMA);
      this.#db.exec(FTS_SCHEMA);
    } catch (error) {
      const code = (error as { code?: string }).code;
      throw new IndexUnavailableError(
        `fts5 is unavailable in this runtime: ${code ?? String(error)}`,
        this.#path,
      );
    }
  }

  #meta(key: string): string | undefined {
    const row = this.#db
      .prepare("SELECT value FROM retrieval_meta WHERE key = ?")
      .get(key) as unknown as { value: string } | undefined;
    return row?.value;
  }

  #setMeta(key: string, value: string): void {
    this.#db
      .prepare(
        "INSERT INTO retrieval_meta (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value",
      )
      .run(key, value);
  }

  async #load(repair: "throw" | "rebuild"): Promise<void> {
    const rows = this.#db
      .prepare("SELECT * FROM retrieval_documents ORDER BY id ASC")
      .all() as unknown as DocumentRow[];
    const stored = this.#meta("format_version");
    const expected = this.#options.expectedSchemaVersion;
    // A format this build did not write is not row-read at all: the rows are a
    // cache of an embedding, and an embedding cannot be migrated in place, so
    // either version bit rebuilds instead of half-reading (#171 AC4).
    const versionMismatch =
      stored !== undefined &&
      (stored !== String(FORMAT_VERSION) ||
        (expected !== undefined && stored !== String(expected)));
    if (rows.length > 0 && (versionMismatch || stored === undefined)) {
      this.#documents = rows.map(fromRow);
      await this.#rebuildFromRows(rows);
      return;
    }

    this.#documents = rows.map(fromRow);
    this.#vectors = this.#readVectors();
    const missing = this.#documents.filter((document) => !this.#vectors.has(document.id));
    // A dropped FTS table is recreated by `CREATE ... IF NOT EXISTS`, so the
    // damage shows up as a row-count disagreement, not as an error from SQLite.
    const ftsRows = Number(
      (
        this.#db.prepare("SELECT COUNT(*) AS n FROM retrieval_fts").get() as unknown as {
          n: number;
        }
      ).n,
    );
    const ftsShort = this.#documents.length > 0 && ftsRows !== this.#documents.length;
    if ((missing.length > 0 || ftsShort) && repair === "throw") {
      throw new IndexCorruptError(
        `index is incomplete (${missing.length} document(s) without a vector, ` +
          `${ftsRows} FTS rows for ${this.#documents.length} documents); ` +
          'open with repair: "rebuild" to recover',
        this.#path,
      );
    }
    if (missing.length > 0 || ftsShort) {
      await this.#rebuildFromRows(rows);
      return;
    }
    this.#inner = this.#documents.length > 0 ? this.#assemble() : null;
  }

  #readVectors(): Map<string, number[]> {
    const rows = this.#db
      .prepare("SELECT id, vector FROM retrieval_vectors")
      .all() as unknown as { id: string; vector: string }[];
    return new Map(rows.map((row) => [row.id, JSON.parse(row.vector) as number[]]));
  }

  #assemble(): LocalRetrievalIndex {
    const options: LocalRetrievalIndexOptions = {
      embedding: this.#embedding,
      ...(this.#options.bm25 ? { bm25: this.#options.bm25 } : {}),
      ...(this.#options.candidateLimit !== undefined
        ? { candidateLimit: this.#options.candidateLimit }
        : {}),
      ...(this.#options.minScore !== undefined
        ? { minScore: this.#options.minScore }
        : {}),
    };
    return LocalRetrievalIndex.fromStored(this.#documents, this.#vectors, options);
  }

  #writeDocument(document: RetrievalDocument, vector: number[]): void {
    const hash = docHash(document);
    const at = new Date().toISOString();
    this.#db
      .prepare(
        `INSERT INTO retrieval_documents (id, title, text, url, metadata, snapshot_hash, doc_hash, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(id) DO UPDATE SET
           title = excluded.title, text = excluded.text, url = excluded.url,
           metadata = excluded.metadata, snapshot_hash = excluded.snapshot_hash,
           doc_hash = excluded.doc_hash, updated_at = excluded.updated_at`,
      )
      .run(
        document.id,
        document.title,
        document.text,
        document.url,
        JSON.stringify(document.metadata),
        document.snapshot_hash ?? null,
        hash,
        at,
      );
    this.#db
      .prepare(
        "INSERT INTO retrieval_vectors (id, vector, dimension) VALUES (?, ?, ?) ON CONFLICT(id) DO UPDATE SET vector = excluded.vector, dimension = excluded.dimension",
      )
      .run(document.id, JSON.stringify(vector), vector.length);
    this.#writeFts(document);
  }

  #writeFts(document: RetrievalDocument): void {
    this.#db.prepare("DELETE FROM retrieval_fts WHERE id = ?").run(document.id);
    this.#db
      .prepare("INSERT INTO retrieval_fts (id, title, text) VALUES (?, ?, ?)")
      .run(document.id, document.title, document.text);
  }

  /** Re-derive every vector and FTS row from the stored documents. */
  async rebuild(): Promise<void> {
    const rows = this.#db
      .prepare("SELECT * FROM retrieval_documents ORDER BY id ASC")
      .all() as unknown as DocumentRow[];
    await this.#rebuildFromRows(rows);
  }

  async #rebuildFromRows(rows: DocumentRow[]): Promise<void> {
    const documents = rows.map(fromRow);
    if (documents.length === 0) {
      this.#setMeta("format_version", String(FORMAT_VERSION));
      this.#documents = [];
      this.#vectors = new Map();
      this.#inner = null;
      return;
    }
    const values = await this.#embedding.embed(documents.map(embeddingText));
    if (values.length !== documents.length) {
      throw new Error("embedding provider returned the wrong number of vectors");
    }
    const dimension = values[0]?.length ?? 0;
    if (dimension === 0) throw new Error("embedding vectors must not be empty");
    const vectors = new Map<string, number[]>();
    documents.forEach((document, index) => {
      const vector = values[index];
      if (!vector || vector.length !== dimension) {
        throw new Error(`embedding dimension mismatch for ${document.id}`);
      }
      vectors.set(document.id, vector);
    });
    this.#db.exec("BEGIN IMMEDIATE");
    try {
      this.#db.prepare("DELETE FROM retrieval_fts").run();
      this.#db.prepare("DELETE FROM retrieval_vectors").run();
      for (const document of documents) this.#writeDocument(document, vectors.get(document.id) ?? []);
      this.#setMeta("format_version", String(FORMAT_VERSION));
      this.#db.exec("COMMIT");
    } catch (error) {
      this.#db.exec("ROLLBACK");
      throw error;
    }
    this.#documents = documents;
    this.#vectors = vectors;
    this.#inner = documents.length > 0 ? this.#assemble() : null;
  }

  /** Insert or update documents, embedding only the ones whose content changed. */
  async upsert(documents: RetrievalDocument[]): Promise<{ embedded: number }> {
    const ids = documents.map((document) => document.id);
    if (new Set(ids).size !== ids.length) {
      throw new Error("duplicate retrieval document in upsert");
    }
    const existing = new Map<string, string>();
    const lookup = this.#db.prepare("SELECT doc_hash FROM retrieval_documents WHERE id = ?");
    for (const id of ids) {
      const row = lookup.get(id) as unknown as { doc_hash: string } | undefined;
      if (row) existing.set(id, row.doc_hash);
    }
    const changed = documents.filter(
      (document) => existing.get(document.id) !== docHash(document),
    );
    const values =
      changed.length === 0
        ? []
        : await this.#embedding.embed(changed.map(embeddingText));
    if (values.length !== changed.length) {
      throw new Error("embedding provider returned the wrong number of vectors");
    }
    const vectors = new Map(changed.map((document, index) => [document.id, values[index] ?? []]));
    this.#db.exec("BEGIN IMMEDIATE");
    try {
      changed.forEach((document) => {
        const vector = vectors.get(document.id) ?? [];
        if (vector.length === 0) throw new Error(`empty vector for ${document.id}`);
        this.#writeDocument(document, vector);
        this.#vectors.set(document.id, vector);
      });
      if (this.#meta("format_version") === undefined) {
        this.#setMeta("format_version", String(FORMAT_VERSION));
      }
      this.#db.exec("COMMIT");
    } catch (error) {
      this.#db.exec("ROLLBACK");
      throw error;
    }
    const byId = new Map(this.#documents.map((document) => [document.id, document]));
    for (const document of documents) byId.set(document.id, document);
    this.#documents = [...byId.values()].sort((left, right) =>
      left.id < right.id ? -1 : left.id > right.id ? 1 : 0,
    );
    this.#inner = this.#documents.length > 0 ? this.#assemble() : null;
    return { embedded: changed.length };
  }

  /** Remove documents from all three tables. Unknown ids are ignored. */
  delete(ids: string[]): void {
    this.#db.exec("BEGIN IMMEDIATE");
    try {
      const removeFts = this.#db.prepare("DELETE FROM retrieval_fts WHERE id = ?");
      const removeVector = this.#db.prepare("DELETE FROM retrieval_vectors WHERE id = ?");
      const removeDocument = this.#db.prepare("DELETE FROM retrieval_documents WHERE id = ?");
      for (const id of ids) {
        removeFts.run(id);
        removeVector.run(id);
        removeDocument.run(id);
        this.#vectors.delete(id);
      }
      this.#db.exec("COMMIT");
    } catch (error) {
      this.#db.exec("ROLLBACK");
      throw error;
    }
    const gone = new Set(ids);
    this.#documents = this.#documents.filter((document) => !gone.has(document.id));
    this.#inner = this.#documents.length > 0 ? this.#assemble() : null;
  }

  /** FTS5 candidates for a query; the ranking then happens in memory. */
  #candidates(text: string): Set<string> {
    const tokens = tokenize(text);
    if (tokens.length === 0) return new Set();
    const match = tokens.map((token) => `"${token.replace(/"/g, '""')}"`).join(" OR ");
    try {
      const rows = this.#db
        .prepare("SELECT id FROM retrieval_fts WHERE retrieval_fts MATCH ?")
        .all(match) as unknown as { id: string }[];
      return new Set(rows.map((row) => row.id));
    } catch (error) {
      throw new IndexCorruptError(
        `retrieval_fts is not queryable: ${String(error)}`,
        this.#path,
      );
    }
  }

  async searchDetailed(query: RetrievalQuery): Promise<RetrievalHit[]> {
    if (!this.#inner) return [];
    const candidates = this.#candidates(query.text);
    if (candidates.size === 0) return [];
    const hits = await this.#inner.searchDetailed(query);
    return hits.filter((hit) => candidates.has(hit.id));
  }

  async search(
    query: string,
    limitOrOptions: number | { limit?: number; minScore?: number } = 10,
  ): Promise<SearchHit[]> {
    if (!this.#inner) return [];
    const options =
      typeof limitOrOptions === "number" ? { limit: limitOrOptions } : limitOrOptions;
    const candidates = this.#candidates(query);
    if (candidates.size === 0) return [];
    const hits = await this.#inner.search(query, options);
    return hits.filter((hit) => candidates.has(hit.id));
  }

  stats(): PersistentIndexStats {
    const documents = this.#db
      .prepare("SELECT COUNT(*) AS n FROM retrieval_documents")
      .get() as unknown as { n: number };
    const vectors = this.#db
      .prepare("SELECT COUNT(*) AS n FROM retrieval_vectors")
      .get() as unknown as { n: number };
    const ftsRows = this.#db
      .prepare("SELECT COUNT(*) AS n FROM retrieval_fts")
      .get() as unknown as { n: number };
    return {
      documents: Number(documents.n),
      vectors: Number(vectors.n),
      formatVersion: Number(this.#meta("format_version") ?? 0),
      ftsRows: Number(ftsRows.n),
    };
  }

  close(): void {
    this.#db.close();
  }
}
