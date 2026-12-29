import { StoreCryptoError, generateDek, isSealed, loadKek, openBytes, seal, sealBytes, unseal } from "./crypto.js";
import { DatabaseSync } from "node:sqlite";
import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import {
  MemoryEdgeError,
  PrincipalError,
  SnapshotIntegrityError,
  assertPrincipalKind,
  assertStrongToken,
  assertValid,
  explainConnection,
  hashContent,
  newId,
  normaliseScopes,
} from "@latent/core";

export { KEK_BYTES, SEALED_PREFIX, StoreCryptoError, generateDek, hasSealedEnvelopeShape, isSealed, loadKek, openBytes, seal, sealBytes, unseal } from "./crypto.js";
export type { StoreCryptoCode } from "./crypto.js";
export { StoreCalibrator } from "./calibrator.js";
export type { CalibrationRecordStore } from "./calibrator.js";
import type {
  Brief,
  CalibrationPair,
  Claim,
  ContentSnapshot,
  ConstraintState,
  Fragment,
  Gate,
  Idea,
  IdeaStatus,
  MemoryEdge,
  MemoryNodeRef,
  MemoryNodeType,
  MemoryRelation,
  Outcome,
  PageCursor,
  Principal,
  PrincipalKind,
  Scope,
  Spec,
  UsageOutcome,
  UsageQuery,
  UsageRecord,
  UsageRow,
  UsageTotals,
} from "@latent/core";

/**
 * Migrations are ordered and applied through `PRAGMA user_version`. A new shape
 * adds a migration; it never rewrites history in place.
 */
const BASE_SCHEMA = `
CREATE TABLE IF NOT EXISTS fragments (
  id TEXT PRIMARY KEY,
  captured_at TEXT NOT NULL,
  data TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS ideas (
  id TEXT PRIMARY KEY,
  status TEXT NOT NULL,
  version INTEGER NOT NULL,
  data TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS claims (
  id TEXT PRIMARY KEY,
  idea_id TEXT NOT NULL,
  status TEXT NOT NULL,
  data TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS gates (
  id TEXT PRIMARY KEY,
  idea_id TEXT NOT NULL,
  status TEXT NOT NULL,
  data TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS briefs (
  id TEXT PRIMARY KEY,
  idea_id TEXT NOT NULL,
  data TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS constraint_states (
  idea_id TEXT PRIMARY KEY,
  data TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS events (
  id TEXT PRIMARY KEY,
  at TEXT NOT NULL,
  type TEXT NOT NULL,
  subject TEXT NOT NULL,
  data TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_claims_idea ON claims(idea_id);
CREATE INDEX IF NOT EXISTS idx_gates_idea ON gates(idea_id);
CREATE INDEX IF NOT EXISTS idx_briefs_idea ON briefs(idea_id);
CREATE INDEX IF NOT EXISTS idx_events_subject ON events(subject);
`;

const MEMORY_SCHEMA = `
ALTER TABLE fragments ADD COLUMN deleted_at TEXT;
CREATE TABLE IF NOT EXISTS edges (
  id TEXT PRIMARY KEY,
  owner_id TEXT NOT NULL,
  from_type TEXT NOT NULL,
  from_id TEXT NOT NULL,
  to_type TEXT NOT NULL,
  to_id TEXT NOT NULL,
  relation TEXT NOT NULL,
  weight REAL NOT NULL,
  created_at TEXT NOT NULL,
  deleted_at TEXT,
  data TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_edges_owner ON edges(owner_id);
CREATE INDEX IF NOT EXISTS idx_edges_from ON edges(from_type, from_id);
CREATE INDEX IF NOT EXISTS idx_edges_to ON edges(to_type, to_id);
`;

const USAGE_SCHEMA = `
CREATE TABLE IF NOT EXISTS model_usage (
  id TEXT PRIMARY KEY,
  job_id TEXT NOT NULL,
  model TEXT NOT NULL,
  prompt_tokens INTEGER NOT NULL,
  completion_tokens INTEGER NOT NULL,
  cost_cny REAL NOT NULL,
  at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_model_usage_job ON model_usage(job_id);
CREATE INDEX IF NOT EXISTS idx_model_usage_at ON model_usage(at);
`;

/**
 * Every priced response is metered, not only the accepted ones: a rejected or
 * truncated call still costs money, so the row records how it ended and the
 * cap bounds total spend. Defaulted, so version-3 rows read as accepted.
 */
const USAGE_OUTCOME_SCHEMA = `
ALTER TABLE model_usage ADD COLUMN outcome TEXT NOT NULL DEFAULT 'accepted';
`;

/**
 * Who answered (#180): the endpoint's host and the seed the call was made
 * with. `model` already exists, so only these two are added. Older rows are
 * backfilled as `unknown` / NULL rather than guessed — a row that predates the
 * column cannot be given an identity it never had.
 */
const USAGE_PROVIDER_SCHEMA = `
ALTER TABLE model_usage ADD COLUMN provider_host TEXT NOT NULL DEFAULT 'unknown';
ALTER TABLE model_usage ADD COLUMN seed INTEGER;
`;

/**
 * Content snapshots (#174): what a source said at a point in time, addressed by
 * the sha256 of its content. The row is the content itself — a brief that cites
 * `snapshot_hash` has to be able to resolve it after a restart, and a hash that
 * does not match its row is refused on read, not trusted.
 */
const SNAPSHOT_SCHEMA = `
CREATE TABLE IF NOT EXISTS snapshots (
  hash TEXT PRIMARY KEY,
  content TEXT NOT NULL,
  url TEXT NOT NULL,
  title TEXT,
  fetched_at TEXT NOT NULL
);
`;

const MIGRATIONS: string[] = [
  BASE_SCHEMA,
  MEMORY_SCHEMA,
  USAGE_SCHEMA,
  USAGE_OUTCOME_SCHEMA,
  // #180's provider columns and #174's snapshot table are registered after the
  // outbox, at the module end: a migration inserted before it is skipped by every
  // database that already ran the outbox.
];

type Row = { data: string };

function parse<T>(row: Row | undefined): T | null {
  return row ? (JSON.parse(row.data) as T) : null;
}

const MEMORY_NODE_TYPES = new Set<string>([
  "fragment",
  "idea",
  "claim",
  "gate",
  "outcome",
]);

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function memoryImportError(
  reason: string,
  message: string,
  details: Record<string, unknown> = {},
): MemoryImportError {
  return new MemoryImportError("INVALID_MEMORY_EXPORT", message, {
    reason,
    ...details,
  });
}

function parseNodeRef(value: unknown): MemoryNodeRef | null {
  if (!isRecord(value)) return null;
  const keys = Object.keys(value).sort();
  if (keys.length !== 2 || keys[0] !== "id" || keys[1] !== "type") return null;
  if (typeof value.id !== "string" || value.id.length === 0) return null;
  if (typeof value.type !== "string" || !MEMORY_NODE_TYPES.has(value.type)) {
    return null;
  }
  return { type: value.type as MemoryNodeType, id: value.id };
}

/** The content identity of an edge: timestamps are deliberately left out. */
function memoryEdgeContent(edge: MemoryEdge): string {
  return JSON.stringify({
    owner_id: edge.owner_id,
    from: { type: edge.from.type, id: edge.from.id },
    to: { type: edge.to.type, id: edge.to.id },
    relation: edge.relation,
    weight: edge.weight ?? 1,
    provenance: edge.provenance,
  });
}

function memoryEndpoints(edges: MemoryEdge[]): MemoryNodeRef[] {
  const nodes = new Map<string, MemoryNodeRef>();
  for (const edge of edges) {
    for (const ref of [edge.from, edge.to]) {
      nodes.set(`${ref.type}:${ref.id}`, ref);
    }
  }
  return [...nodes.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([, ref]) => ref);
}

export interface ListEdgeOptions {
  /** Required: an edge belongs to one tenant, and a list without one is a bug. */
  ownerId: string;
  node?: MemoryNodeRef;
  relation?: MemoryRelation;
  includeDeleted?: boolean;
}

export interface MemorySearchHit {
  type: MemoryNodeType;
  id: string;
  label: string;
}

export interface MemoryExport {
  schema_version: "1.0.0";
  exported_at: string;
  owner_id: string;
  nodes: MemoryNodeRef[];
  edges: MemoryEdge[];
}

export interface MemoryImportResult {
  owner_id: string;
  imported: number;
  skipped: number;
  conflicts: number;
}

/**
 * `#711`: a memory export is an untrusted file. Every refusal is named, and a
 * refusal happens before the first write, so an invalid file cannot leave half
 * a graph behind.
 */
export class MemoryImportError extends Error {
  readonly code: "INVALID_MEMORY_EXPORT" | "MEMORY_IMPORT_OWNER_MISMATCH";
  readonly details?: Record<string, unknown>;

  constructor(
    code: "INVALID_MEMORY_EXPORT" | "MEMORY_IMPORT_OWNER_MISMATCH",
    message: string,
    details?: Record<string, unknown>,
  ) {
    super(message);
    this.name = "MemoryImportError";
    this.code = code;
    this.details = details;
  }
}

/** A stored idempotent response, keyed by the caller's `Idempotency-Key`. */
export interface IdempotencyRecord {
  key: string;
  fingerprint: string;
  status: number;
  body: string;
  created_at: string;
}

export interface DeleteFragmentResult {
  deleted: boolean;
  reason?: "not_found" | "in_use";
  orphanedIdeas: string[];
}

/**
 * `#206`: a database whose `PRAGMA user_version` is ahead of this build was written
 * by a newer Latent. Opening it would run this build's queries against a shape it
 * does not know, and the first write could drop a column a newer build needs, so
 * the open refuses before it reads anything (#160's single-writer rule still holds).
 */
export class SchemaVersionError extends Error {
  readonly code = "SCHEMA_VERSION_AHEAD";
  constructor(
    readonly path: string,
    readonly found: number,
    readonly supported: number,
  ) {
    super(
      `database ${path} is at schema version ${String(found)} but this build supports ${String(supported)}; ` +
        "it was written by a newer Latent and will not be opened or migrated down",
    );
    this.name = "SchemaVersionError";
  }
}

export interface JobListOptions {
  readonly status?: JobStatus;
  readonly limit?: number;
  readonly before?: { readonly updated_at: string; readonly id: string };
}

/** The store's own ceiling; a direct caller cannot ask for the whole table. */
const JOB_LIST_MAX = 200;

function clampJobLimit(rawLimit: number | undefined): number {
  const raw = rawLimit ?? 50;
  return Number.isFinite(raw) ? Math.min(JOB_LIST_MAX, Math.max(1, Math.trunc(raw))) : 50;
}

export class Store {
  readonly #db: DatabaseSync;
  /** Non-null once this store has a key: every write seals, every read unseals. */
  #cipher: { dek: Buffer; keyVersion: number } | null = null;

  constructor(path = ":memory:", options: { kek?: Buffer | null } = {}) {
    this.#db = new DatabaseSync(path);
    this.#db.exec("PRAGMA busy_timeout = 5000;"); // #689: before the first read
    let backup: string | null = null;
    if (path !== ":memory:") {
      this.#refuseFuture(path);
      // The copy has to be taken before the first pragma that writes the header:
      // `journal_mode = WAL` alone changes bytes, and the rollback promises the
      // pre-open file, not "the file as it was after we switched journal modes".
      if (this.#version() < MIGRATIONS.length) backup = this.#backup(path);
    }
    this.#db.exec("PRAGMA journal_mode = WAL;");
    this.#db.exec("PRAGMA foreign_keys = ON;");
    this.#migrate(path, backup);
    this.#openEnvelope(options.kek === undefined ? loadKek(process.env) : options.kek);
  }

  /**
   * `#168` AC1: a database with a keyring row (or any sealed row) will not open
   * plaintext. A key on a plaintext database bootstraps the envelope; the old
   * rows stay readable until they are rewritten, which is the migration path.
   */
  /**
   * `#168`: a file whose keyring row was deleted still holds sealed rows. Opening
   * it plaintext would hand `#decode` ciphertext and let the next write land
   * unsealed, so the envelope refuses rather than downgrade.
   */
  #hasSealedRows(): boolean {
    const probes: ReadonlyArray<readonly [string, string]> = [
      ["fragments", "data"],
      ["ideas", "data"],
      ["idea_versions", "data"],
      ["claims", "data"],
      ["events", "data"],
      ["outbox", "payload"],
    ];
    for (const [table, column] of probes) {
      const exists = this.#db
        .prepare("SELECT 1 AS ok FROM sqlite_master WHERE type = 'table' AND name = ?")
        .get(table) as { ok?: number } | undefined;
      if (exists === undefined) continue;
      const sealed = this.#db
        .prepare(`SELECT 1 AS ok FROM ${table} WHERE ${column} LIKE 'v1:%' LIMIT 1`)
        .get() as { ok?: number } | undefined;
      if (sealed !== undefined) return true;
    }
    return false;
  }

  #openEnvelope(kek: Buffer | null): void {
    if (kek !== null && kek.length !== 32) {
      throw new StoreCryptoError(
        "ENC_KEY_INVALID",
        `this store key is ${String(kek.length)} bytes; AES-256 needs 32`,
      );
    }
    const ring = this.#db
      .prepare("SELECT key_version, wrapped_dek FROM keyring WHERE id = 1")
      .get() as { key_version: number; wrapped_dek: string } | undefined;
    if (ring !== undefined) {
      if (kek === null) {
        throw new StoreCryptoError(
          "ENC_KEY_MISSING",
          "this database is encrypted; set LATENT_STORE_KEK or LATENT_STORE_KEK_FILE to open it",
        );
      }
      let dek: Buffer;
      try {
        dek = Buffer.from(unseal(kek, ring.wrapped_dek), "base64");
      } catch {
        throw new StoreCryptoError(
          "DECRYPT_FAILED",
          "the store key does not unwrap this database's data key",
        );
      }
      this.#cipher = { dek, keyVersion: Number(ring.key_version) };
      return;
    }
    if (this.#hasSealedRows()) {
      throw new StoreCryptoError(
        "DECRYPT_FAILED",
        "this database has sealed rows but no keyring row; its data key is gone",
      );
    }
    if (kek === null) return;
    const dek = generateDek();
    this.#db
      .prepare(
        "INSERT INTO keyring (id, key_version, wrapped_dek, created_at) VALUES (1, 1, ?, ?)",
      )
      .run(seal(kek, dek.toString("base64")), new Date().toISOString());
    this.#cipher = { dek, keyVersion: 1 };
  }

  /** The key version rows written from now on belong to; `null` when plaintext. */
  keyVersion(): number | null {
    return this.#cipher?.keyVersion ?? null;
  }

  /**
   * `#168` AC4: re-wrap the same DEK under a new KEK and bump `key_version`.
   * Data rows are untouched — that is the whole point of an envelope.
   */
  rotateKey(nextKek: Buffer): number {
    if (nextKek.length !== 32) {
      throw new StoreCryptoError(
        "ENC_KEY_INVALID",
        `the next store key is ${String(nextKek.length)} bytes; AES-256 needs 32`,
      );
    }
    if (this.#cipher === null) {
      throw new StoreCryptoError(
        "ENC_KEY_MISSING",
        "rotateKey needs an open key; set LATENT_STORE_KEK first",
      );
    }
    const version = this.#cipher.keyVersion + 1;
    this.#db
      .prepare("UPDATE keyring SET key_version = ?, wrapped_dek = ? WHERE id = 1")
      .run(version, seal(nextKek, this.#cipher.dek.toString("base64")));
    this.#cipher = { dek: this.#cipher.dek, keyVersion: version };
    return version;
  }

  #encode(value: unknown): string {
    const json = JSON.stringify(value);
    return this.#cipher === null ? json : seal(this.#cipher.dek, json);
  }

  #decode<T>(raw: string): T {
    if (isSealed(raw)) {
      if (this.#cipher === null) {
        throw new StoreCryptoError(
          "DECRYPT_FAILED",
          "this row is sealed but the store opened without a key",
        );
      }
      return JSON.parse(unseal(this.#cipher.dek, raw)) as T;
    }
    return JSON.parse(raw) as T;
  }

  #parseRow<T>(row: Row | undefined): T | null {
    return row === undefined ? null : this.#decode<T>(row.data);
  }

  /**
   * The first read of the file: a downgrade must not run a pragma that can
   * write, and `journal_mode = WAL` does write.
   */
  #version(): number {
    const row = this.#db.prepare("PRAGMA user_version").get() as
      | { user_version: number }
      | undefined;
    return Number(row?.user_version ?? 0);
  }

  #refuseFuture(path: string): void {
    const found = this.#version();
    if (found > MIGRATIONS.length) {
      this.#db.close();
      throw new SchemaVersionError(path, found, MIGRATIONS.length);
    }
  }

  /**
   * Copy the database next to itself and prove the copy is readable before a
   * migration runs. A plain copy, not `VACUUM INTO`: the rollback promise is
   * "byte-identical", and a vacuumed copy has different bytes by construction.
   */
  #backup(path: string): string {
    const stamp = new Date().toISOString().replaceAll(":", "-");
    const backup = `${path}.bak-${stamp}`;
    copyFileSync(path, backup);
    const wal = `${path}-wal`;
    if (existsSync(wal)) copyFileSync(wal, `${backup}-wal`);
    const shm = `${path}-shm`;
    if (existsSync(shm)) copyFileSync(shm, `${backup}-shm`);
    const copy = new DatabaseSync(backup);
    try {
      const check = copy.prepare("PRAGMA integrity_check").get() as
        | { integrity_check: string }
        | undefined;
      if (check?.integrity_check !== "ok") {
        throw new Error(`backup of ${path} failed integrity_check: ${String(check?.integrity_check)}`);
      }
    } finally {
      copy.close();
    }
    return backup;
  }

  /** Put the verified copy back and release the handle, so the failure is not a lock. */
  #restore(path: string, backup: string): void {
    this.#db.close();
    for (const suffix of ["-wal", "-shm"]) {
      if (existsSync(`${path}${suffix}`)) rmSync(`${path}${suffix}`, { force: true });
    }
    copyFileSync(backup, path);
    if (existsSync(`${backup}-wal`)) copyFileSync(`${backup}-wal`, `${path}-wal`);
    if (existsSync(`${backup}-shm`)) copyFileSync(`${backup}-shm`, `${path}-shm`);
  }

  #migrate(path: string, backup: string | null): void {
    const current = this.#version();
    let backfill = false;
    let ownerScoping = false;
    try {
      for (let index = current; index < MIGRATIONS.length; index += 1) {
        const sql = MIGRATIONS[index];
        if (sql === undefined) continue;
        this.#db.exec("BEGIN");
        try {
          this.#db.exec(sql);
          this.#db.exec(`PRAGMA user_version = ${index + 1}`);
          this.#db.exec("COMMIT");
        } catch (error) {
          this.#db.exec("ROLLBACK");
          throw error;
        }
        if (index === IDEA_VERSIONS_MIGRATION) backfill = true;
        if (index === OWNER_MIGRATION) ownerScoping = true;
      }
      // The backfill is part of the migration, not an afterthought: it is the step
      // that reads the new column, so a failure there leaves the same half-state.
      if (backfill) this.#backfillIdeaVersions();
      // Same contract as the backfill: applying the columns is part of the
      // migration, so a failure there restores the pre-open bytes.
      if (ownerScoping) this.#applyOwnerScoping();
    } catch (error) {
      // `ROLLBACK` undoes the SQL, not the bytes: SQLite keeps the file it grew into
      // and its `-wal`. Restore the verified copy so "byte-identical" is literal.
      if (backup !== null) this.#restore(path, backup);
      throw error;
    }
  }

  /**
   * The backfill is code rather than SQL inside the migration because a legacy
   * database is not required to have the `ideas` table: a v1 file from before
   * the memory migration only has `fragments`, and a raw `SELECT ... FROM ideas`
   * would abort the migration for a table that does not exist yet (#160).
   */
  /**
   * `#165`: a child row (claim, gate, brief, constraint) may only be written for
   * an idea the writer owns. A missing head row is allowed — several callers
   * write children inside the transaction that creates the idea.
   */
  #assertIdeaOwner(ideaId: string, ownerId: string): void {
    const row = this.#db
      .prepare("SELECT owner_id FROM ideas WHERE id = ?")
      .get(ideaId) as { owner_id: string } | undefined;
    if (row !== undefined && row.owner_id !== ownerId) {
      throw ownerMismatch("idea", ideaId, ownerId);
    }
  }

  #backfillIdeaVersions(): void {
    const table = this.#db
      .prepare("SELECT 1 AS ok FROM sqlite_master WHERE type = 'table' AND name = 'ideas'")
      .get() as { ok?: number } | undefined;
    if (table === undefined) return;
    this.#db.exec(
      `INSERT OR IGNORE INTO idea_versions (idea_id, version, data)
       SELECT id, version, data FROM ideas;`,
    );
  }

  /**
   * Add the tenant column to every table that exists and lacks it. Idempotent on
   * purpose: a database rewound to the previous `user_version` (a test fixture, a
   * restored backup from the same day) runs this migration again, and a second
   * `ADD COLUMN` would abort with `duplicate column name`.
   */
  #applyOwnerScoping(): void {
    const tables = [
      "fragments",
      "ideas",
      "claims",
      "gates",
      "briefs",
      "constraint_states",
      "events",
      "snapshots",
      // `outcomes` carries free-text `notes` and `listOutcomes()` used to answer
      // every owner's rows (#165): it is tenant content too, not a counter.
      "outcomes",
    ] as const;
    for (const table of tables) {
      const exists = this.#db
        .prepare("SELECT 1 AS ok FROM sqlite_master WHERE type = 'table' AND name = ?")
        .get(table) as { ok?: number } | undefined;
      if (exists === undefined) continue;
      const columns = this.#db.prepare(`PRAGMA table_info(${table})`).all() as Array<{
        name: string;
      }>;
      if (!columns.some((column) => column.name === "owner_id")) {
        this.#db.exec(
          `ALTER TABLE ${table} ADD COLUMN owner_id TEXT NOT NULL DEFAULT 'local';`,
        );
      }
      this.#db.exec(`CREATE INDEX IF NOT EXISTS idx_${table}_owner ON ${table}(owner_id);`);
    }
  }

  schemaVersion(): number {
    const row = this.#db.prepare("PRAGMA user_version").get() as
      | { user_version: number }
      | undefined;
    return Number(row?.user_version ?? 0);
  }

  close(): void {
    this.#db.close();
  }

  // --- fragments -----------------------------------------------------------

  putFragment(fragment: Fragment, ownerId: string): void {
    assertValid("fragment", fragment);
    const owner = requireOwner(ownerId);
    const write = this.#db
      .prepare(
        `INSERT INTO fragments (id, captured_at, data, owner_id) VALUES (?, ?, ?, ?)
         ON CONFLICT(id) DO UPDATE SET data = excluded.data
         WHERE fragments.owner_id = excluded.owner_id`,
      )
      .run(fragment.id, fragment.captured_at, this.#encode(fragment), owner);
    if (Number(write.changes) === 0) throw ownerMismatch("fragment", fragment.id, owner);
  }

  getFragment(id: string, ownerId: string): Fragment | null {
    const owner = requireOwner(ownerId);
    const row = this.#db
      .prepare(
        "SELECT data FROM fragments WHERE id = ? AND owner_id = ? AND deleted_at IS NULL",
      )
      .get(id, owner) as Row | undefined;
    return this.#parseRow<Fragment>(row);
  }

  /**
   * Keyset page, not an offset: `captured_at DESC, id DESC` is the one order the
   * index can serve, and a caller that deletes the first row between pages must
   * not shift the second page up by one (#170).
   */
  listFragments(ownerId: string, limit = 200, cursor?: PageCursor): Fragment[] {
    const owner = requireOwner(ownerId);
    const rows = cursor
      ? (this.#db
          .prepare(
            `SELECT data FROM fragments WHERE owner_id = ? AND deleted_at IS NULL
               AND (captured_at < ? OR (captured_at = ? AND id < ?))
             ORDER BY captured_at DESC, id DESC LIMIT ?`,
          )
          .all(owner, cursor.created_at, cursor.created_at, cursor.id, limit) as Row[])
      : (this.#db
          .prepare(
            `SELECT data FROM fragments WHERE owner_id = ? AND deleted_at IS NULL
             ORDER BY captured_at DESC, id DESC LIMIT ?`,
          )
          .all(owner, limit) as Row[]);
    return rows.map((r) => this.#decode<Fragment>(r.data));
  }

  // --- ideas ---------------------------------------------------------------

  putIdea(idea: Idea, ownerId: string): void {
    assertValid("idea", idea);
    const owner = requireOwner(ownerId);
    const written = JSON.stringify(idea);
    // One transaction: a head row without its version row is exactly the
    // history loss this migration exists to stop. Joined, not nested, when the
    // caller already opened one (`application.develop` wraps several writes).
    this.#atomic(() => {
      const existing = this.getIdeaVersion(idea.id, idea.version, owner);
      const head = this.getIdea(idea.id, owner);
      if (existing !== null) {
        if (head !== null && head.version === idea.version) {
          // The head is not history yet: the brief compiler attaches `brief_ref`
          // to the version it just transitioned to, and refusing that would force
          // a version bump to record one field. It is replaced in place, never
          // appended twice.
          this.#db
            .prepare(
              `UPDATE idea_versions SET data = ? WHERE idea_id = ? AND version = ?`,
            )
            .run(this.#encode(idea), idea.id, idea.version);
        } else if (JSON.stringify(existing) !== written) {
          // Anything behind the head is history: a later state may not overwrite
          // it, and a lower version may not come back as the head.
          throw storeCodeError(
            "STORE_IDEA_VERSION_IMMUTABLE",
            `idea ${idea.id} version ${idea.version} is history and cannot be rewritten`,
          );
        } else {
          return;
        }
      } else {
        // A version the store never recorded can still be an old state coming
        // back: a migrated database backfilled only its head version, so a
        // retried or replayed write of v2 against a v3 idea has no version row
        // to compare with. Without this guard it would insert v2 and rewind the
        // head, leaving v3 readable as "later" while `getIdea` answered with a
        // stale state — and a later v3 write would then be refused as history.
        if (head !== null && idea.version <= head.version) {
          throw storeCodeError(
            "STORE_IDEA_VERSION_IMMUTABLE",
            `idea ${idea.id} version ${idea.version} is behind the head (${head.version}) and cannot become the head`,
          );
        }
        this.#db
          .prepare(
            `INSERT INTO idea_versions (idea_id, version, data) VALUES (?, ?, ?)`,
          )
          .run(idea.id, idea.version, this.#encode(idea));
      }
      const write = this.#db
        .prepare(
          `INSERT INTO ideas (id, status, version, data, owner_id) VALUES (?, ?, ?, ?, ?)
           ON CONFLICT(id) DO UPDATE SET
             status = excluded.status,
             version = excluded.version,
             data = excluded.data
           WHERE ideas.owner_id = excluded.owner_id`,
        )
        .run(idea.id, idea.status, idea.version, this.#encode(idea), owner);
      if (Number(write.changes) === 0) throw ownerMismatch("idea", idea.id, owner);
    });
  }

  getIdeaVersion(id: string, version: number, ownerId: string): Idea | null {
    const owner = requireOwner(ownerId);
    const row = this.#db
      .prepare(
        `SELECT v.data FROM idea_versions v JOIN ideas i ON i.id = v.idea_id
          WHERE v.idea_id = ? AND v.version = ? AND i.owner_id = ?`,
      )
      .get(id, version, owner) as Row | undefined;
    return this.#parseRow<Idea>(row);
  }

  listIdeaVersions(id: string, ownerId: string): Idea[] {
    const owner = requireOwner(ownerId);
    const rows = this.#db
      .prepare(
        `SELECT v.data FROM idea_versions v JOIN ideas i ON i.id = v.idea_id
          WHERE v.idea_id = ? AND i.owner_id = ? ORDER BY v.version ASC`,
      )
      .all(id, owner) as Row[];
    return rows.map((r) => this.#decode<Idea>(r.data));
  }

  // --- outcomes (append-only) ---------------------------------------------

  putOutcome(outcome: Outcome, ownerId: string): void {
    assertValid("outcome", outcome);
    const owner = requireOwner(ownerId);
    try {
      this.#db
        .prepare(
          `INSERT INTO outcomes (id, idea_id, decided_at, data, owner_id) VALUES (?, ?, ?, ?, ?)`,
        )
        .run(
          outcome.id,
          outcome.idea_id,
          outcome.decided_at,
          JSON.stringify(outcome),
          owner,
        );
    } catch (error) {
      // The primary key is the guard: SQLite raises UNIQUE for the second
      // writer, including a writer in another process that won the race.
      if (uniqueViolation(error, "outcomes.id")) {
        throw storeCodeError(
          "STORE_OUTCOME_DUPLICATE",
          `outcome ${outcome.id} is already recorded; a correction is a new outcome that supersedes it`,
        );
      }
      throw error;
    }
  }

  getOutcome(id: string, ownerId: string): Outcome | null {
    const owner = requireOwner(ownerId);
    const row = this.#db
      .prepare("SELECT data FROM outcomes WHERE id = ? AND owner_id = ?")
      .get(id, owner) as Row | undefined;
    return parse<Outcome>(row);
  }

  // --- calibration records (append-only) ----------------------------------

  /**
   * Append one served `(prediction, outcome)` pair. The owner is part of the
   * insert, never inferred from a default; a caller with no owner is refused
   * before any row exists. There is no update or delete path.
   */
  appendCalibrationRecord(
    prediction: { id: string; confidence: number },
    outcome: { id: string; value: boolean },
    ownerId: string,
    at: Date = new Date(),
  ): void {
    const owner = requireOwner(ownerId);
    this.#db
      .prepare(
        `INSERT INTO calibration_records
           (owner_id, prediction_id, confidence, outcome_id, success, recorded_at)
         VALUES (?, ?, ?, ?, ?, ?)`,
      )
      .run(
        owner,
        prediction.id,
        prediction.confidence,
        outcome.id,
        outcome.value ? 1 : 0,
        at.toISOString(),
      );
  }

  /**
   * Submit a job, or return the one that already exists for `(kind, key)`.
   *
   * The lookup-then-insert runs inside one `IMMEDIATE` transaction, so two
   * processes racing on the same key cannot both insert; the unique index is
   * the backstop that turns the loser into the existing row rather than an
   * exception (#184 AC3).
   */
  submitJob(input: {
    kind: string;
    key: string;
    checkpoint?: string | null;
    at?: Date;
  }): Job {
    return this.transaction(() => this.#submitJobInTx(input));
  }

  /** `submitJob` without its transaction, for callers that write more with it. */
  #submitJobInTx(input: {
    kind: string;
    key: string;
    checkpoint?: string | null;
    at?: Date;
  }): Job {
    const at = (input.at ?? new Date()).toISOString();
    {
      const live = () =>
        this.#db
          .prepare(
            `SELECT jobs.*, (SELECT not_before FROM job_retry WHERE job_id = jobs.id) AS not_before
               FROM jobs WHERE kind = ? AND key = ? AND status NOT IN ('done', 'failed', 'cancelled')`,
          )
          .get(input.kind, input.key) as unknown as JobRow | undefined;

      const existing = live();
      if (existing) return rowToJob(existing);
      try {
        const id = newId("job");
        this.#db
          .prepare(
            "INSERT INTO jobs (id, kind, key, status, attempts, checkpoint, created_at, updated_at) VALUES (?, ?, ?, 'queued', 0, ?, ?, ?)",
          )
          .run(id, input.kind, input.key, input.checkpoint ?? null, at, at);
        // `#202` AC1: a reader of `events` has to be able to see the job the
        // queue accepted, not just the one a callback finished. Written in the
        // insert's transaction so a rolled-back submit does not announce itself.
        this.appendEvent(
          "job.queued",
          `job:${id}`,
          JOB_EVENT_OWNER,
          { job_id: id, kind: input.kind },
          at,
        );
        const created = this.getJob(id);
        if (created) return created;
        throw new JobError(`job vanished after insert: ${id}`, "JOB_NOT_FOUND");
      } catch (error) {
        // The unique index is the backstop: if a writer won the race between
        // the lookup above and this insert, return its row instead of failing.
        const raced = live();
        if (raced) return rowToJob(raced);
        throw error;
      }
    }
  }

  getJob(id: string): Job | null {
    const row = this.#db
      .prepare(
        `SELECT jobs.*, (SELECT not_before FROM job_retry WHERE job_id = jobs.id) AS not_before
           FROM jobs WHERE id = ?`,
      )
      .get(id) as unknown as JobRow | undefined;
    return row ? rowToJob(row) : null;
  }

  /**
   * `#575`: the read surface over the queue the server exposes. The sort key is
   * `(updated_at, id)` and the cursor is the last row a caller saw, so two jobs
   * written in the same millisecond are still paged without a duplicate or a
   * skip. The limit is clamped here as well as at the HTTP edge: a direct store
   * caller must not be able to ask for the whole table.
   */
  listJobs(options: JobListOptions = {}): Job[] {
    return this.#selectJobs(options, clampJobLimit(options.limit));
  }

  /**
   * One page plus whether a further row exists, decided here rather than at the
   * HTTP edge. `#575` review: the handler probes with `limit + 1`, but a probe of
   * `201` clamps to `200`, so a full page reported `next_cursor: null` while one
   * row was still unread. The extra row has to be fetched inside the clamp.
   */
  listJobsPage(options: JobListOptions = {}): { jobs: Job[]; has_more: boolean } {
    const limit = clampJobLimit(options.limit);
    const rows = this.#selectJobs(options, limit + 1);
    return { jobs: rows.slice(0, limit), has_more: rows.length > limit };
  }

  #selectJobs(options: JobListOptions, limit: number): Job[] {
    const where: string[] = [];
    const params: (string | number)[] = [];
    if (options.status !== undefined) {
      where.push("status = ?");
      params.push(options.status);
    }
    if (options.before !== undefined) {
      where.push("(updated_at < ? OR (updated_at = ? AND id < ?))");
      params.push(options.before.updated_at, options.before.updated_at, options.before.id);
    }
    const clause = where.length === 0 ? "" : `WHERE ${where.join(" AND ")}`;
    const rows = this.#db
      .prepare(
        `SELECT jobs.*, (SELECT not_before FROM job_retry WHERE job_id = jobs.id) AS not_before
           FROM jobs ${clause}
          ORDER BY updated_at DESC, id DESC
          LIMIT ?`,
      )
      .all(...params, limit) as unknown as JobRow[];
    return rows.map(rowToJob);
  }

  /**
   * Move a job along the state machine. An edge that is not in
   * `JOB_TRANSITIONS` is refused with `JOB_INVALID_TRANSITION`, which is a
   * store error rather than a silent no-op: a caller that asks a finished job to
   * run again has a bug, and hiding it would make the machine unobservable.
   *
   * `error` is only meaningful with `failed`, and is what makes a failed job say
   * why. A stored status outside the machine (hand-edited row, or a state from a
   * newer build) is a `JOB_UNKNOWN_STATUS` rather than a `TypeError` from
   * indexing the edge table.
   */
  transitionJob(id: string, status: JobStatus, at?: Date, error?: string): Job {
    return this.transaction(() => this.#transitionJobInTx(id, status, at, error));
  }

  /**
   * The body of `transitionJob` without its transaction, so a caller that has
   * to write more than the transition in the same block can own the
   * `BEGIN IMMEDIATE` itself. `spendJobBudget` is the caller that needs this:
   * the failure and the `job.budget_exhausted` event must commit together.
   */
  #transitionJobInTx(id: string, status: JobStatus, at?: Date, error?: string): Job {
    const when = (at ?? new Date()).toISOString();
    {
      const current = this.getJob(id);
      if (!current) throw new JobError(`job not found: ${id}`, "JOB_NOT_FOUND");
      if (!Object.hasOwn(JOB_TRANSITIONS, current.status)) {
        throw new JobError(
          `JOB_UNKNOWN_STATUS: ${String(current.status)} (job ${id})`,
          "JOB_UNKNOWN_STATUS",
        );
      }
      const from = current.status;
      if (!JOB_TRANSITIONS[from].includes(status)) {
        throw new JobError(
          `JOB_INVALID_TRANSITION: ${from} -> ${status} (job ${id})`,
          "JOB_INVALID_TRANSITION",
        );
      }
      this.#db
        .prepare("UPDATE jobs SET status = ?, updated_at = ?, error = ? WHERE id = ?")
        .run(status, when, status === "failed" ? (error ?? null) : null, id);
      const next = this.getJob(id);
      if (!next) throw new JobError(`job vanished: ${id}`, "JOB_NOT_FOUND");
      return next;
    }
  }

  /**
   * Mark a running job alive (#184 AC2). This is the heartbeat the sweep reads:
   * a worker calls it at least every `STALE_AFTER` while a segment runs, and
   * then `reclaimStaleJobs` can tell "still working" from "the process died".
   * Without a call like this the sweep is a timer that guesses, which the review
   * of #417 reproduced as a live job being paused mid-run.
   */
  touchJob(id: string, at?: Date): Job {
    const when = (at ?? new Date()).toISOString();
    return this.transaction(() => {
      const current = this.getJob(id);
      if (!current) throw new JobError(`job not found: ${id}`, "JOB_NOT_FOUND");
      if (current.status !== "running") {
        throw new JobError(
          `JOB_NOT_RUNNING: ${current.status} (job ${id})`,
          "JOB_NOT_RUNNING",
        );
      }
      this.#db.prepare("UPDATE jobs SET updated_at = ? WHERE id = ?").run(when, id);
      const next = this.getJob(id);
      if (!next) throw new JobError(`job vanished: ${id}`, "JOB_NOT_FOUND");
      return next;
    });
  }

  /**
   * Reclaim jobs a dead process left `running`. A job is stale when its last
   * write is older than `STALE_AFTER`; a live worker keeps that fresh through
   * `touchJob()`, so staleness means "no heartbeat", not "long job". The row
   * moves to `paused` with the checkpoint intact and `attempts` incremented, so
   * `resumeJob()` continues from where it stopped instead of redoing a finished
   * segment (#184 AC2).
   */
  reclaimStaleJobs(now: Date = new Date()): Job[] {
    const cutoff = new Date(now.getTime() - STALE_AFTER_MS).toISOString();
    const when = now.toISOString();
    const stale = this.#db
      .prepare("SELECT * FROM jobs WHERE status = 'running' AND updated_at < ? ORDER BY updated_at ASC")
      .all(cutoff) as unknown as JobRow[];
    if (stale.length === 0) return [];
    return this.transaction(() => {
      const update = this.#db.prepare(
        "UPDATE jobs SET status = 'paused', attempts = attempts + 1, updated_at = ? WHERE id = ?",
      );
      const reclaimed: Job[] = [];
      for (const row of stale) {
        update.run(when, row.id);
        const next = this.getJob(row.id);
        if (next) reclaimed.push(next);
      }
      return reclaimed;
    });
  }

  /**
   * Cancel a job (#184 AC4). A terminal job is left as it is — cancelling a
   * finished job is not an error, it is a no-op — while any other state moves
   * to `cancelled`, which releases the key because only open jobs hold it.
   */
  cancelJob(id: string, at?: Date): Job {
    const job = this.getJob(id);
    if (!job) throw new JobError(`job not found: ${id}`, "JOB_NOT_FOUND");
    if (job.status === "cancelled" || job.status === "done" || job.status === "failed") {
      return job;
    }
    return this.transitionJob(id, "cancelled", at);
  }

  /**
   * How many jobs hold a slot. `MAX_OPEN_JOBS`-style caps count this set, so a
   * cancel frees one without the cap ever being read here (#184 AC4).
   */
  openJobCount(): number {
    const row = this.#db
      .prepare(
        "SELECT COUNT(*) AS n FROM jobs WHERE status IN ('queued', 'running', 'paused')",
      )
      .get() as unknown as { n: number };
    return Number(row.n);
  }

  /**
   * How many jobs are `running` right now — the number a claim cap reads
   * (`#577`).
   *
   * `openJobCount()` counts `queued` and `paused` rows too, so a runner that
   * refused to claim while more rows were open than the cap would stop the
   * moment a backlog existed and never drain it. The cap is about work in
   * flight, which is this number; the open count stays the submission guard it
   * already was.
   */
  runningJobCount(): number {
    const row = this.#db
      .prepare("SELECT COUNT(*) AS n FROM jobs WHERE status = 'running'")
      .get() as unknown as { n: number };
    return Number(row.n);
  }

  /**
   * `#203` AC3. The clock is an argument, not `Date.now()`: a follow-up is
   * "due" against a time the caller chose, which is what makes the 30/90-day
   * boundaries testable without waiting.
   */
  recordFollowUp(input: {
    ownerId: string;
    id: string;
    idea_id: string;
    due_at: string;
    note: string;
    at?: Date;
  }): FollowUpRecord {
    const owner = requireOwner(input.ownerId);
    // `#776`: a follow-up is a child of an idea, and this write is not inside
    // the idea-creation transaction. Unlike `#assertIdeaOwner`, a missing parent
    // is refused as well: there is no owner to attach the row to.
    if (this.getIdea(input.idea_id, owner) === null) {
      throw ownerMismatch("idea", input.idea_id, owner);
    }
    // Idempotent on (idea_id, due_at, note): a second identical call is the same
    // reminder and returns the row that already exists, including its original
    // `recorded_at` and id.
    this.#db
      .prepare(
        `INSERT INTO idea_followups (id, idea_id, due_at, note, recorded_at)
         VALUES (?, ?, ?, ?, ?)
         ON CONFLICT DO NOTHING`,
      )
      .run(input.id, input.idea_id, input.due_at, input.note, (input.at ?? new Date()).toISOString());
    const row = this.#db
      .prepare(
        "SELECT * FROM idea_followups WHERE idea_id = ? AND due_at = ? AND note = ?",
      )
      .get(input.idea_id, input.due_at, input.note) as unknown as FollowUpRecord | undefined;
    return { ...(row as FollowUpRecord) };
  }

  /** Oldest due first: the thing that has been waiting longest is read first. */
  dueFollowUps(ownerId: string, now: Date): FollowUpRecord[] {
    const owner = requireOwner(ownerId);
    const rows = this.#db
      .prepare(
        `SELECT f.* FROM idea_followups f
           JOIN ideas i ON i.id = f.idea_id
          WHERE i.owner_id = ? AND f.due_at <= ?
          ORDER BY f.due_at ASC, f.id ASC`,
      )
      .all(owner, now.toISOString()) as unknown as FollowUpRecord[];
    return rows.map((row) => ({ ...row }));
  }

  /**
   * Write a suggestion row as the core book produced it (#201). The store does
   * not validate the transition: `SuggestionBook` owns that, and a second
   * opinion here would be a second rule that can disagree.
   */
  putSuggestion(suggestion: SuggestionRecord): void {
    this.#db
      .prepare(
        `INSERT INTO suggestions
           (id, idea_id, kind, payload, status, proposed_by, decided_by, decided_at, edit_diff, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(id) DO UPDATE SET
           kind = excluded.kind, payload = excluded.payload, status = excluded.status,
           decided_by = excluded.decided_by, decided_at = excluded.decided_at,
           edit_diff = excluded.edit_diff, updated_at = excluded.updated_at`,
      )
      .run(
        suggestion.id,
        suggestion.idea_id,
        suggestion.kind,
        JSON.stringify(suggestion.payload),
        suggestion.status,
        suggestion.proposed_by,
        suggestion.decided_by,
        suggestion.decided_at,
        suggestion.edit_diff == null ? null : JSON.stringify(suggestion.edit_diff),
        suggestion.created_at,
        suggestion.updated_at,
      );
  }

  getSuggestion(id: string): SuggestionRecord | null {
    const row = this.#db
      .prepare("SELECT * FROM suggestions WHERE id = ?")
      .get(id) as unknown as SuggestionRow | undefined;
    return row ? rowToSuggestion(row) : null;
  }

  /** Newest first, because a list of suggestions is read as a feed. */
  listSuggestions(ideaId?: string): SuggestionRecord[] {
    const rows = (
      ideaId === undefined
        ? this.#db.prepare("SELECT * FROM suggestions ORDER BY created_at DESC, id ASC").all()
        : this.#db
            .prepare(
              "SELECT * FROM suggestions WHERE idea_id = ? ORDER BY created_at DESC, id ASC",
            )
            .all(ideaId)
    ) as unknown as SuggestionRow[];
    return rows.map(rowToSuggestion);
  }

  /** Resume a paused job from its checkpoint (#184 AC2). */
  resumeJob(id: string, at?: Date): Job {
    const job = this.getJob(id);
    if (!job) throw new JobError(`job not found: ${id}`, "JOB_NOT_FOUND");
    return this.transitionJob(id, "running", at);
  }

  /**
   * Take the oldest queued job and mark it running, or return null (#197 AC1).
   *
   * The row selection and the write are one statement on purpose. A
   * `SELECT` followed by an `UPDATE ... WHERE id = ?` looks equivalent and is
   * not: two connections both read the same queued row and both write it, so
   * the second worker runs a job the first is already running. Here the loser's
   * `AND status = 'queued'` re-checks the row inside the same statement and
   * matches nothing, which is why the two-connection test in
   * `job-queue.test.ts` is the one that decides whether this works.
   *
   * `paused` rows are never returned: after a crash `reclaimStaleJobs()` parks
   * them, and continuing one is a decision the caller makes with `resumeJob()`.
   */
  claimNextJob(at: Date = new Date()): Job | null {
    return this.transaction(() => this.#claimNextJobInTx(at));
  }

  #claimNextJobInTx(at: Date): Job | null {
    const row = this.#db
      .prepare(
        `UPDATE jobs
            SET status = 'running', attempts = attempts + 1, updated_at = ?
          WHERE id = (
            SELECT id FROM jobs WHERE status = 'queued'
              AND NOT EXISTS (
                SELECT 1 FROM job_retry r WHERE r.job_id = jobs.id AND r.not_before > ?
              )
            ORDER BY created_at ASC, id ASC LIMIT 1
          )
            AND status = 'queued'
          RETURNING *`,
      )
      .get(at.toISOString(), at.toISOString()) as unknown as JobRow | undefined;
    if (!row) return null;
    // The delay did its job when the row was claimed; leaving it behind would
    // make the next requeue start from a stale instant.
    this.#db.prepare("DELETE FROM job_retry WHERE job_id = ?").run(row.id);
    // `#202` AC1: the claim is the moment a job stops waiting and starts running,
    // and it is the only place that knows both the instant and the attempt.
    this.appendEvent(
      "job.started",
      `job:${row.id}`,
      JOB_EVENT_OWNER,
      { job_id: row.id, attempt: row.attempts },
      at.toISOString(),
    );
    return rowToJob(row);
  }

  /** Finish a running job (#197 AC1). A job that is not running is refused. */
  /**
   * Finish a job and spend the callback nonce as one unit (#183 AC2). The
   * reviewer's counterexample: recording the nonce first, then transitioning,
   * burns the credential when the transition throws -- the runtime sees 409,
   * retries the same signed delivery, and is told it replayed a nonce whose
   * callback never landed. Here a failed transition rolls the INSERT back, so the
   * same delivery is retried against the real state instead of a dead one.
   */
  completeJobOnce(
    id: string,
    nonce: string,
    meta: Record<string, unknown> = {},
    at: Date = new Date(),
  ): Job {
    return this.transaction(() => {
      if (!this.recordCallbackNonce(nonce, id, at)) {
        throw new JobError(
          `CALLBACK_REPLAYED: nonce ${nonce} was already accepted`,
          "CALLBACK_REPLAYED",
        );
      }
      const job = this.getJob(id);
      if (!job) throw new JobError(`job not found: ${id}`, "JOB_NOT_FOUND");
      if (job.status !== "running") {
        throw new JobError(`JOB_NOT_RUNNING: ${job.status} (job ${id})`, "JOB_NOT_RUNNING");
      }
      const done = this.#transitionJobInTx(id, "done", at);
      this.appendEvent(
        "job.completed",
        `job:${id}`,
        JOB_EVENT_OWNER,
        { job_id: id, nonce, ...meta },
        at.toISOString(),
      );
      return done;
    });
  }

  /**
   * Record an accepted callback nonce (#183 AC2). `true` means this call won the
   * primary key, so the caller may apply the callback; `false` means another
   * delivery already consumed it. The INSERT decides, not a prior SELECT: a
   * check-then-write passes a single-caller test and loses the race to two
   * deliveries that arrive together, which is the case this table exists for.
   */
  recordCallbackNonce(nonce: string, jobId: string, at: Date = new Date()): boolean {
    if (nonce.trim() === "") {
      throw new JobError(
        "CALLBACK_NONCE_EMPTY: a callback must carry a nonce",
        "CALLBACK_NONCE_EMPTY",
      );
    }
    const info = this.#db
      .prepare(
        "INSERT INTO callback_nonces (nonce, job_id, seen_at) VALUES (?, ?, ?) ON CONFLICT(nonce) DO NOTHING",
      )
      .run(nonce, jobId, at.toISOString());
    return Number(info.changes) === 1;
  }

  completeJob(id: string, at?: Date): Job {
    const job = this.getJob(id);
    if (!job) throw new JobError(`job not found: ${id}`, "JOB_NOT_FOUND");
    if (job.status !== "running") {
      throw new JobError(`JOB_NOT_RUNNING: ${job.status} (job ${id})`, "JOB_NOT_RUNNING");
    }
    return this.transitionJob(id, "done", at);
  }

  /** Give up on a running job, recording why (#197 AC1). */
  failJob(id: string, reason: string, at?: Date): Job {
    const job = this.getJob(id);
    if (!job) throw new JobError(`job not found: ${id}`, "JOB_NOT_FOUND");
    if (reason.trim() === "") {
      throw new JobBudgetError(
        "JOB_FAIL_REASON_EMPTY: a failed job must say why",
        "JOB_FAIL_REASON_EMPTY",
      );
    }
    return this.transitionJob(id, "failed", at, reason);
  }

  /** Read a job's budget ledger, or null when none was set (#197 AC3). */
  getJobBudget(id: string): JobBudget | null {
    const row = this.#db
      .prepare('SELECT job_id, unit, "limit", used, updated_at FROM job_budget WHERE job_id = ?')
      .get(id) as unknown as JobBudgetRow | undefined;
    return row ? rowToJobBudget(row) : null;
  }

  /**
   * Set (or replace) the budget a job may spend (#197 AC3).
   *
   * The unit is checked against the three currencies rather than stored as
   * given: a typo like `"euro"` would otherwise create a ledger that the guard
   * never reads, which is an unmetered job that believes it is metered.
   */
  setJobBudget(
    id: string,
    budget: { unit: JobBudgetUnit; limit: number },
    at: Date = new Date(),
  ): JobBudget {
    const job = this.getJob(id);
    if (!job) throw new JobError(`job not found: ${id}`, "JOB_NOT_FOUND");
    if (!JOB_BUDGET_UNITS.includes(budget.unit)) {
      throw new JobBudgetError(
        `JOB_BUDGET_INVALID_UNIT: ${String(budget.unit)} (job ${id})`,
        "JOB_BUDGET_INVALID_UNIT",
      );
    }
    if (!Number.isInteger(budget.limit) || budget.limit <= 0) {
      throw new JobBudgetError(
        `JOB_BUDGET_INVALID_LIMIT: ${String(budget.limit)} (job ${id})`,
        "JOB_BUDGET_INVALID_LIMIT",
      );
    }
    this.#db
      .prepare(
        `INSERT INTO job_budget (job_id, unit, "limit", used, updated_at) VALUES (?, ?, ?, 0, ?)
         ON CONFLICT(job_id) DO UPDATE SET unit = excluded.unit, "limit" = excluded."limit",
           updated_at = excluded.updated_at`,
      )
      .run(id, budget.unit, budget.limit, at.toISOString());
    const stored = this.getJobBudget(id);
    if (!stored) throw new JobError(`budget vanished after write: ${id}`, "JOB_NOT_FOUND");
    return stored;
  }

  /**
   * Spend against a job's budget, refusing before the work happens (#197 AC3).
   *
   * The overrun is decided *before* the caller is allowed to make the model
   * call, and the failure and its event are written in one transaction: a job
   * that ran out of budget and nobody was told about is the state this card
   * exists to make impossible. The throw happens after the transaction
   * commits, because throwing inside it would roll the failure back.
   */
  spendJobBudget(id: string, delta: number, at: Date = new Date()): number {
    const job = this.getJob(id);
    if (!job) throw new JobError(`job not found: ${id}`, "JOB_NOT_FOUND");
    if (!Number.isInteger(delta) || delta <= 0) {
      throw new JobBudgetError(
        `JOB_BUDGET_INVALID_DELTA: ${String(delta)} (job ${id})`,
        "JOB_BUDGET_INVALID_DELTA",
      );
    }
    if (job.status !== "running") {
      throw new JobBudgetError(
        `JOB_BUDGET_NOT_RUNNING: ${job.status} (job ${id})`,
        "JOB_BUDGET_NOT_RUNNING",
      );
    }
    const budget = this.getJobBudget(id);
    if (!budget) {
      throw new JobBudgetError(
        `JOB_BUDGET_NOT_FOUND: no ledger for job ${id}`,
        "JOB_BUDGET_NOT_FOUND",
      );
    }
    const used = budget.used;
    if (used + delta > budget.limit) {
      const when = at.toISOString();
      this.transaction(() => {
        this.#transitionJobInTx(
          id,
          "failed",
          at,
          `budget exhausted: ${delta} needed, ${budget.limit - used} of ${budget.limit} ${budget.unit} left`,
        );
        this.appendEvent(
          "job.budget_exhausted",
          `job:${id}`,
          JOB_EVENT_OWNER,
          { job_id: id, unit: budget.unit, limit: budget.limit, used, requested: delta },
          when,
        );
      });
      throw new JobBudgetError(
        `JOB_BUDGET_EXHAUSTED: ${delta} needed, ${budget.limit - used} left (job ${id})`,
        "JOB_BUDGET_EXHAUSTED",
      );
    }
    const next = used + delta;
    this.#db
      .prepare("UPDATE job_budget SET used = ?, updated_at = ? WHERE job_id = ?")
      .run(next, at.toISOString(), id);
    return budget.limit - next;
  }

  /**
   * Re-queue a running job after a transient failure, or bury it (#197 AC4).
   *
   * `attempts` is the number of claims, so the delay doubles with each one:
   * `baseDelayMs * 2^(attempts-1)`. The delay is stored as `not_before` and
   * `claimNextJob` skips rows before it, which is the difference between a retry
   * and a hot loop that burns the whole budget in a second.
   *
   * When the attempts are gone the job does not silently disappear: it fails
   * with a reason a person can read and leaves a `dead_letter` row, because a
   * failure nobody can list is a failure nobody can fix.
   */
  scheduleRetry(
    id: string,
    options: { reason: string; maxAttempts?: number; baseDelayMs?: number; at?: Date },
  ): { kind: "job"; job: Job } | { kind: "dead_letter"; letter: DeadLetter } {
    const at = options.at ?? new Date();
    const maxAttempts = options.maxAttempts ?? DEFAULT_MAX_ATTEMPTS;
    const baseDelayMs = options.baseDelayMs ?? DEFAULT_RETRY_BASE_MS;
    if (!Number.isInteger(maxAttempts) || maxAttempts < 1) {
      throw new RetryError(
        `JOB_RETRY_INVALID_MAX: ${String(maxAttempts)} (job ${id})`,
        "JOB_RETRY_INVALID_MAX",
      );
    }
    if (!Number.isInteger(baseDelayMs) || baseDelayMs < 0) {
      throw new RetryError(
        `JOB_RETRY_INVALID_DELAY: ${String(baseDelayMs)} (job ${id})`,
        "JOB_RETRY_INVALID_DELAY",
      );
    }
    const job = this.getJob(id);
    if (!job) throw new JobError(`job not found: ${id}`, "JOB_NOT_FOUND");
    if (job.status !== "running") {
      throw new RetryError(
        `JOB_RETRY_NOT_RUNNING: ${job.status} (job ${id})`,
        "JOB_RETRY_NOT_RUNNING",
      );
    }
    const reason = options.reason.trim();
    if (reason === "") {
      throw new RetryError(
        `JOB_RETRY_REASON_EMPTY: a retry must say what failed (job ${id})`,
        "JOB_RETRY_REASON_EMPTY",
      );
    }

    if (job.attempts >= maxAttempts) {
      const letter = this.transaction(() => {
        const letterId = newId("dlq");
        this.#db
          .prepare(
            `INSERT INTO dead_letter (id, job_id, kind, key, reason, attempts, created_at)
             VALUES (?, ?, ?, ?, ?, ?, ?)`,
          )
          .run(letterId, job.id, job.kind, job.key, reason, job.attempts, at.toISOString());
        this.#transitionJobInTx(
          job.id,
          "failed",
          at,
          `retries exhausted after ${job.attempts} attempts: ${reason}`,
        );
        this.appendEvent(
          "job.dead_letter",
          `job:${job.id}`,
          JOB_EVENT_OWNER,
          { job_id: job.id, kind: job.kind, reason, attempts: job.attempts },
          at.toISOString(),
        );
        const row = this.getDeadLetter(letterId);
        if (!row) throw new JobError(`dead letter vanished: ${letterId}`, "JOB_NOT_FOUND");
        return row;
      });
      return { kind: "dead_letter", letter };
    }

    const delay = baseDelayMs * 2 ** (job.attempts - 1);
    const notBefore = new Date(at.getTime() + delay).toISOString();
    const requeued = this.transaction(() => {
      this.#transitionJobInTx(job.id, "queued", at);
      this.#db
        .prepare(
          "INSERT INTO job_retry (job_id, not_before) VALUES (?, ?) ON CONFLICT(job_id) DO UPDATE SET not_before = excluded.not_before",
        )
        .run(job.id, notBefore);
      this.appendEvent(
        "job.retry_scheduled",
        `job:${job.id}`,
        JOB_EVENT_OWNER,
        { job_id: job.id, reason, attempt: job.attempts, delay_ms: delay, not_before: notBefore },
        at.toISOString(),
      );
      const next = this.getJob(job.id);
      if (!next) throw new JobError(`job vanished: ${job.id}`, "JOB_NOT_FOUND");
      return next;
    });
    return { kind: "job", job: requeued };
  }

  /** Read one dead letter, or null (#197 AC4). */
  getDeadLetter(id: string): DeadLetter | null {
    const row = this.#db.prepare("SELECT * FROM dead_letter WHERE id = ?").get(id) as unknown as
      | DeadLetterRow
      | undefined;
    return row ? rowToDeadLetter(row) : null;
  }

  /** Every dead letter, oldest first (#197 AC4). */
  listDeadLetters(): DeadLetter[] {
    const rows = this.#db
      .prepare("SELECT * FROM dead_letter ORDER BY created_at ASC, id ASC")
      .all() as unknown as DeadLetterRow[];
    return rows.map(rowToDeadLetter);
  }

  /**
   * Re-run a dead letter as a *new* job, for a human only (#197 AC4).
   *
   * A model may not call this: replaying is re-spending budget on work that
   * already failed, which is a decision, and decisions that spend money are the
   * human's (`#201`'s rule). The failed job is left exactly as it was; the
   * replay creates a fresh queued row and records on the letter who did it, so
   * "replayed twice" is refused rather than duplicated.
   */
  replayDeadLetter(id: string, principal: ReplayPrincipal, at: Date = new Date()): Job {
    if (principal?.kind !== "human") {
      throw new DeadLetterError(
        `JOBDLQ_FORBIDDEN: replay of ${id} needs a human principal, got ${String(principal?.kind)}`,
        "JOBDLQ_FORBIDDEN",
      );
    }
    return this.transaction(() => {
      const letter = this.getDeadLetter(id);
      if (!letter) {
        throw new DeadLetterError(`JOBDLQ_NOT_FOUND: ${id}`, "JOBDLQ_NOT_FOUND");
      }
      if (letter.replayed_job_id !== null) {
        throw new DeadLetterError(
          `JOBDLQ_ALREADY_REPLAYED: ${id} became ${letter.replayed_job_id}`,
          "JOBDLQ_ALREADY_REPLAYED",
        );
      }
      const job = this.#submitJobInTx({ kind: letter.kind, key: letter.key, at });
      this.#db
        .prepare(
          "UPDATE dead_letter SET replayed_job_id = ?, replayed_by = ?, replayed_at = ? WHERE id = ?",
        )
        .run(job.id, principal.id, at.toISOString(), id);
      this.appendEvent(
        "job.dead_letter_replayed",
        `job:${letter.job_id}`,
        JOB_EVENT_OWNER,
        { dead_letter_id: id, job_id: letter.job_id, replayed_job_id: job.id, by: principal.id },
        at.toISOString(),
      );
      return job;
    });
  }

  readOutcomes(ideaId: string, ownerId: string): Outcome[] {
    const owner = requireOwner(ownerId);
    const rows = this.#db
      .prepare(
        `SELECT data FROM outcomes WHERE idea_id = ? AND owner_id = ?
         ORDER BY decided_at ASC, id ASC`,
      )
      .all(ideaId, owner) as Row[];
    return rows.map((r) => JSON.parse(r.data) as Outcome);
  }

  /**
   * Every outcome, ordered by (idea_id, decided_at) so a global prior can be
   * recomputed deterministically. Read-only: the append-only writer above is
   * the only mutation path.
   */
  listOutcomes(ownerId: string): Outcome[] {
    const owner = requireOwner(ownerId);
    const rows = this.#db
      .prepare(
        `SELECT data FROM outcomes WHERE owner_id = ?
         ORDER BY idea_id ASC, decided_at ASC, id ASC`,
      )
      .all(owner) as Row[];
    return rows.map((r) => JSON.parse(r.data) as Outcome);
  }

  /**
   * Every calibration pair the owner recorded, in decision order. The order is
   * the one `calibration` scores, so a second reader sees the same first
   * decision as the writer.
   */
  listCalibrationRecords(ownerId: string): CalibrationPair[] {
    const owner = requireOwner(ownerId);
    const rows = this.#db
      .prepare(
        `SELECT prediction_id, confidence, outcome_id, success, recorded_at
         FROM calibration_records WHERE owner_id = ?
         ORDER BY recorded_at ASC, id ASC`,
      )
      .all(owner) as Array<{
      prediction_id: string;
      confidence: number;
      outcome_id: string;
      success: number;
      recorded_at: string;
    }>;
    return rows.map((row) => ({
      prediction: { id: row.prediction_id, confidence: Number(row.confidence) },
      outcome: { id: row.outcome_id, value: Number(row.success) === 1 },
      recorded_at: row.recorded_at,
    }));
  }

  getIdea(id: string, ownerId: string): Idea | null {
    const owner = requireOwner(ownerId);
    const row = this.#db
      .prepare("SELECT data FROM ideas WHERE id = ? AND owner_id = ?")
      .get(id, owner) as Row | undefined;
    return this.#parseRow<Idea>(row);
  }

  /**
   * The sort key lives in the JSON payload, so the page order is an expression
   * over `data`: most recently updated first, which is the order the list has
   * always shown. A cursor is that same expression, so page two continues the
   * list a reader was looking at instead of re-sorting by a hidden column (#170).
   */
  /**
   * `#203` AC4: how many ideas sit in each status. The report divides by the
   * sum, so `total` is the number of rows, not a hard-coded page size.
   */
  ideaStatusCounts(): Record<string, number> {
    const rows = this.#db
      .prepare("SELECT status, COUNT(*) AS n FROM ideas GROUP BY status")
      .all() as unknown as Array<{ status: string; n: number }>;
    const counts: Record<string, number> = {};
    for (const row of rows) counts[row.status] = Number(row.n);
    return counts;
  }

  listIdeas(
    ownerId: string,
    status?: IdeaStatus,
    cursor?: PageCursor,
    limit = 200,
  ): Idea[] {
    const clauses: string[] = ["owner_id = ?"];
    const params: (string | number)[] = [requireOwner(ownerId)];
    if (status !== undefined) {
      clauses.push("status = ?");
      params.push(status);
    }
    const rows = this.#db
      .prepare(`SELECT data FROM ideas WHERE ${clauses.join(" AND ")}`)
      .all(...params) as Row[];
    // The page order used to be a SQL `json_extract` over `data`; that column is
    // sealed now, so the order and the keyset cursor are applied after decode.
    // The same (created_at DESC, id DESC) rule, just not readable by SQLite.
    const created = (idea: Idea): string =>
      typeof idea.updated_at === "string"
        ? idea.updated_at
        : typeof idea.created_at === "string"
          ? idea.created_at
          : "";
    const ordered = rows
      .map((r) => this.#decode<Idea>(r.data))
      .sort((a, b) => {
        const left = created(a);
        const right = created(b);
        return left === right ? (a.id < b.id ? 1 : -1) : left < right ? 1 : -1;
      })
      .filter(
        (idea) =>
          cursor === undefined ||
          created(idea) < cursor.created_at ||
          (created(idea) === cursor.created_at && idea.id < cursor.id),
      );
    return ordered.slice(0, limit);
  }

  // --- idempotency ---------------------------------------------------------

  getIdempotency(key: string): IdempotencyRecord | null {
    const row = this.#db
      .prepare(
        "SELECT key, fingerprint, status, body, created_at FROM idempotency_keys WHERE key = ?",
      )
      .get(key) as IdempotencyRecord | undefined;
    return row ?? null;
  }

  /**
   * Reserve the key **before** the work it guards. A row with `status: 0` means
   * the first request is still running: a second request that finds it must wait
   * for that answer instead of doing the same work twice (#170). Without the
   * reservation, two concurrent retries both read `null`, both write an idea, and
   * `ON CONFLICT DO NOTHING` then hides the loser's side effect while keeping the
   * winner's record — the wrong half of each.
   */
  reserveIdempotency(record: IdempotencyRecord): IdempotencyRecord {
    this.#db
      .prepare(
        `INSERT INTO idempotency_keys (key, fingerprint, status, body, created_at)
         VALUES (?, ?, ?, ?, ?) ON CONFLICT(key) DO NOTHING`,
      )
      .run(record.key, record.fingerprint, record.status, record.body, record.created_at);
    const stored = this.getIdempotency(record.key);
    if (stored === null) {
      throw storeCodeError("IDEMPOTENCY_NOT_STORED", "idempotency record vanished after insert");
    }
    return stored;
  }

  /** Turn a reservation into the response the caller is owed. */
  completeIdempotency(key: string, status: number, body: string): void {
    this.#db
      .prepare("UPDATE idempotency_keys SET status = ?, body = ? WHERE key = ? AND status = 0")
      .run(status, body, key);
  }

  /** Drop a key whose window has closed, so it cannot replay an answer forever. */
  expireIdempotency(key: string): void {
    this.#db.prepare("DELETE FROM idempotency_keys WHERE key = ?").run(key);
  }

  /** Drop a reservation whose work failed, so the caller's retry can own the key. */
  releaseIdempotency(key: string): void {
    this.#db.prepare("DELETE FROM idempotency_keys WHERE key = ? AND status = 0").run(key);
  }

  // --- claims --------------------------------------------------------------

  putClaims(ideaId: string, claims: Claim[], ownerId: string): void {
    const owner = requireOwner(ownerId);
    this.#assertIdeaOwner(ideaId, owner);
    for (const claim of claims) assertValid("claim", claim);
    const stmt = this.#db.prepare(
      `INSERT INTO claims (id, idea_id, status, data, owner_id) VALUES (?, ?, ?, ?, ?)
       ON CONFLICT(id) DO UPDATE SET status = excluded.status, data = excluded.data
       WHERE claims.owner_id = excluded.owner_id`,
    );
    for (const claim of claims) {
      const write = stmt.run(claim.id, ideaId, claim.status, this.#encode(claim), owner);
      if (Number(write.changes) === 0) throw ownerMismatch("claim", claim.id, owner);
    }
  }

  listClaims(ideaId: string, ownerId: string): Claim[] {
    const owner = requireOwner(ownerId);
    const rows = this.#db
      .prepare("SELECT data FROM claims WHERE idea_id = ? AND owner_id = ? ORDER BY id")
      .all(ideaId, owner) as Row[];
    return rows.map((r) => this.#decode<Claim>(r.data));
  }

  // --- gates ---------------------------------------------------------------

  putGates(ideaId: string, gates: Gate[], ownerId: string): void {
    const owner = requireOwner(ownerId);
    this.#assertIdeaOwner(ideaId, owner);
    for (const gate of gates) assertValid("gate", gate);
    const stmt = this.#db.prepare(
      `INSERT INTO gates (id, idea_id, status, data, owner_id) VALUES (?, ?, ?, ?, ?)
       ON CONFLICT(id) DO UPDATE SET status = excluded.status, data = excluded.data
       WHERE gates.owner_id = excluded.owner_id`,
    );
    for (const gate of gates) {
      const write = stmt.run(gate.id, ideaId, gate.status, JSON.stringify(gate), owner);
      if (Number(write.changes) === 0) throw ownerMismatch("gate", gate.id, owner);
    }
  }

  getGate(id: string, ownerId: string): Gate | null {
    const owner = requireOwner(ownerId);
    const row = this.#db
      .prepare("SELECT data FROM gates WHERE id = ? AND owner_id = ?")
      .get(id, owner) as Row | undefined;
    return parse<Gate>(row);
  }

  listGates(ideaId: string, ownerId: string): Gate[] {
    const owner = requireOwner(ownerId);
    const rows = this.#db
      .prepare("SELECT data FROM gates WHERE idea_id = ? AND owner_id = ? ORDER BY id")
      .all(ideaId, owner) as Row[];
    return rows.map((r) => JSON.parse(r.data) as Gate);
  }

  // --- briefs --------------------------------------------------------------

  putBrief(brief: Brief, ownerId: string): void {
    assertValid("brief", brief);
    const owner = requireOwner(ownerId);
    this.#assertIdeaOwner(brief.idea_id, owner);
    const write = this.#db
      .prepare(
        `INSERT INTO briefs (id, idea_id, data, owner_id) VALUES (?, ?, ?, ?)
         ON CONFLICT(id) DO UPDATE SET data = excluded.data
         WHERE briefs.owner_id = excluded.owner_id`,
      )
      .run(brief.id, brief.idea_id, JSON.stringify(brief), owner);
    if (Number(write.changes) === 0) throw ownerMismatch("brief", brief.id, owner);
  }

  getBrief(id: string, ownerId: string): Brief | null {
    const owner = requireOwner(ownerId);
    const row = this.#db
      .prepare("SELECT data FROM briefs WHERE id = ? AND owner_id = ?")
      .get(id, owner) as Row | undefined;
    return parse<Brief>(row);
  }

  /**
   * Append version `n+1` of this idea's brief and return the version number.
   *
   * The `briefs` row stays the current snapshot (`putBrief` above) so every
   * existing reader is unchanged; the history is `brief_versions`, which no method
   * updates. `#191` needs it because `putBrief` overwrote the previous brief with
   * no way back, and the triggers refuse an `UPDATE` or `DELETE` even from SQL, so
   * "append-only" is a property of the file and not a promise about our own code.
   */
  appendBriefVersion(brief: Brief, ownerId: string): number {
    assertValid("brief", brief);
    const owner = requireOwner(ownerId);
    this.#assertIdeaOwner(brief.idea_id, owner);
    let version = 0;
    // `MAX(version)+1` and the insert are one `IMMEDIATE` transaction, and the
    // helper joins a caller's transaction instead of nesting: two concurrent
    // appenders cannot read the same maximum and collide (#191, #446).
    this.#atomic(() => {
      const latest = this.#db
        .prepare("SELECT COALESCE(MAX(version), 0) AS latest FROM brief_versions WHERE idea_id = ?")
        .get(brief.idea_id) as { latest?: number } | undefined;
      version = (latest?.latest ?? 0) + 1;
      this.#db
        .prepare(
          `INSERT INTO brief_versions (id, idea_id, version, body, created_at)
           VALUES (?, ?, ?, ?, ?)`,
        )
        .run(`${brief.id}@${version}`, brief.idea_id, version, JSON.stringify(brief), new Date().toISOString());
    });
    return version;
  }

  /**
   * Write the current `briefs` row and its `brief_versions` row together, in one
   * transaction, and return the version number.
   *
   * `putBrief` followed by `appendBriefVersion` is two transactions at this layer;
   * a crash between them leaves a current row with no history entry, and because
   * `getBriefByIdea` reads the latest version the brief then reads as absent. This
   * is the compile path's single write, joined to an already-open transaction when
   * the application has one (`compileBrief`).
   */
  putBriefWithVersion(brief: Brief, ownerId: string): number {
    assertValid("brief", brief);
    const owner = requireOwner(ownerId);
    let version = 0;
    this.#atomic(() => {
      this.putBrief(brief, owner);
      version = this.appendBriefVersion(brief, owner);
    });
    return version;
  }

  getBriefVersions(
    ideaId: string,
    ownerId: string,
  ): { version: number; at: string; brief: Brief }[] {
    const owner = requireOwner(ownerId);
    const rows = this.#db
      .prepare(
        `SELECT v.version, v.body, v.created_at FROM brief_versions v
           JOIN ideas i ON i.id = v.idea_id
          WHERE v.idea_id = ? AND i.owner_id = ? ORDER BY v.version ASC`,
      )
      .all(ideaId, owner) as { version: number; body: string; created_at: string }[];
    return rows.map((row) => ({
      version: row.version,
      at: row.created_at,
      brief: JSON.parse(row.body) as Brief,
    }));
  }

  getBriefVersion(ideaId: string, version: number, ownerId: string): Brief | null {
    const owner = requireOwner(ownerId);
    const row = this.#db
      .prepare(
        `SELECT v.body FROM brief_versions v JOIN ideas i ON i.id = v.idea_id
          WHERE v.idea_id = ? AND v.version = ? AND i.owner_id = ?`,
      )
      .get(ideaId, version, owner) as { body?: string } | undefined;
    return row?.body === undefined ? null : (JSON.parse(row.body) as Brief);
  }

  /**
   * The latest appended version is the current document: an undo appends the
   * restored body as a new version, so the `briefs` row an older compile wrote
   * is no longer authoritative. A database migrated from before #191 has no
   * history yet, so fall back to its current row.
   */
  getBriefByIdea(ideaId: string, ownerId: string): Brief | null {
    const owner = requireOwner(ownerId);
    const latest = this.#db
      .prepare(
        `SELECT v.body FROM brief_versions v JOIN ideas i ON i.id = v.idea_id
          WHERE v.idea_id = ? AND i.owner_id = ? ORDER BY v.version DESC LIMIT 1`,
      )
      .get(ideaId, owner) as { body?: string } | undefined;
    if (latest?.body !== undefined) return JSON.parse(latest.body) as Brief;
    const row = this.#db
      .prepare(
        "SELECT data FROM briefs WHERE idea_id = ? AND owner_id = ? ORDER BY id DESC LIMIT 1",
      )
      .get(ideaId, owner) as Row | undefined;
    return parse<Brief>(row);
  }

  /** `#191` AC1/AC4: a spec compile is appended, same shape as the brief history. */
  appendSpecVersion(spec: Spec, ownerId: string): number {
    assertValid("spec", spec);
    const owner = requireOwner(ownerId);
    this.#assertIdeaOwner(spec.idea_id, owner);
    let version = 0;
    // `MAX(version)+1` and the insert are one `IMMEDIATE` transaction: two
    // concurrent appenders must not read the same maximum and collide (#438).
    this.#atomic(() => {
      const latest = this.#db
        .prepare("SELECT COALESCE(MAX(version), 0) AS latest FROM spec_versions WHERE idea_id = ?")
        .get(spec.idea_id) as { latest?: number } | undefined;
      version = (latest?.latest ?? 0) + 1;
      this.#db
        .prepare(
          `INSERT INTO spec_versions (id, idea_id, version, body, created_at)
           VALUES (?, ?, ?, ?, ?)`,
        )
        .run(`${spec.id}@${version}`, spec.idea_id, version, JSON.stringify(spec), new Date().toISOString());
    });
    return version;
  }

  getSpecVersions(ideaId: string, ownerId: string): { version: number; at: string; spec: Spec }[] {
    const owner = requireOwner(ownerId);
    const rows = this.#db
      .prepare(
        `SELECT v.version, v.body, v.created_at FROM spec_versions v
           JOIN ideas i ON i.id = v.idea_id
          WHERE v.idea_id = ? AND i.owner_id = ? ORDER BY v.version ASC`,
      )
      .all(ideaId, owner) as { version: number; body: string; created_at: string }[];
    return rows.map((row) => ({
      version: row.version,
      at: row.created_at,
      spec: JSON.parse(row.body) as Spec,
    }));
  }

  getSpecVersion(ideaId: string, version: number, ownerId: string): Spec | null {
    const owner = requireOwner(ownerId);
    const row = this.#db
      .prepare(
        `SELECT v.body FROM spec_versions v JOIN ideas i ON i.id = v.idea_id
          WHERE v.idea_id = ? AND v.version = ? AND i.owner_id = ?`,
      )
      .get(ideaId, version, owner) as { body?: string } | undefined;
    return row?.body === undefined ? null : (JSON.parse(row.body) as Spec);
  }

  // --- constraints ---------------------------------------------------------

  putConstraintState(ideaId: string, state: ConstraintState, ownerId: string): void {
    assertValid("constraint", state);
    const owner = requireOwner(ownerId);
    this.#assertIdeaOwner(ideaId, owner);
    const write = this.#db
      .prepare(
        `INSERT INTO constraint_states (idea_id, data, owner_id) VALUES (?, ?, ?)
         ON CONFLICT(idea_id) DO UPDATE SET data = excluded.data
         WHERE constraint_states.owner_id = excluded.owner_id`,
      )
      .run(ideaId, JSON.stringify(state), owner);
    if (Number(write.changes) === 0) throw ownerMismatch("constraint", ideaId, owner);
  }

  getConstraintState(ideaId: string, ownerId: string): ConstraintState | null {
    const owner = requireOwner(ownerId);
    const row = this.#db
      .prepare("SELECT data FROM constraint_states WHERE idea_id = ? AND owner_id = ?")
      .get(ideaId, owner) as Row | undefined;
    return parse<ConstraintState>(row);
  }

  // --- memory graph --------------------------------------------------------

  putEdge(edge: MemoryEdge): void {
    assertValid("edge", edge);
    // An id identifies one fact. Upserting a different edge over an existing id
    // would silently take over its row (#198), so a mismatch is rejected.
    let row = edge;
    const existing = this.getEdge(edge.id, edge.owner_id);
    if (existing) {
      const sameIdentity =
        existing.owner_id === edge.owner_id &&
        existing.from.type === edge.from.type &&
        existing.from.id === edge.from.id &&
        existing.to.type === edge.to.type &&
        existing.to.id === edge.to.id &&
        existing.relation === edge.relation;
      if (!sameIdentity) {
        throw new MemoryEdgeError(
          "EDGE_ID_CONFLICT",
          `EDGE_ID_CONFLICT: edge id ${edge.id} already names a different edge.`,
        );
      }
      // A re-upsert refreshes weight/state but keeps the first creation time, in
      // the column and in the JSON payload alike.
      row = { ...edge, created_at: existing.created_at };
    }
    this.#db
      .prepare(
        `INSERT INTO edges
           (id, owner_id, from_type, from_id, to_type, to_id, relation, weight, created_at, deleted_at, data)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(id) DO UPDATE SET
           owner_id = excluded.owner_id,
           from_type = excluded.from_type,
           from_id = excluded.from_id,
           to_type = excluded.to_type,
           to_id = excluded.to_id,
           relation = excluded.relation,
           weight = excluded.weight,
           created_at = excluded.created_at,
           deleted_at = excluded.deleted_at,
           data = excluded.data`,
      )
      .run(
        row.id,
        row.owner_id,
        row.from.type,
        row.from.id,
        row.to.type,
        row.to.id,
        row.relation,
        row.weight ?? 1,
        row.created_at,
        row.deleted_at ?? null,
        JSON.stringify(row),
      );
  }

  getEdge(id: string, ownerId: string): MemoryEdge | null {
    const owner = requireOwner(ownerId);
    const row = this.#db
      .prepare("SELECT data FROM edges WHERE id = ? AND owner_id = ?")
      .get(id, owner) as Row | undefined;
    return parse<MemoryEdge>(row);
  }

  listEdges(options: ListEdgeOptions): MemoryEdge[] {
    const clauses: string[] = ["owner_id = ?"];
    const params: Array<string | number> = [requireOwner(options.ownerId)];
    if (options.node) {
      clauses.push(
        "((from_type = ? AND from_id = ?) OR (to_type = ? AND to_id = ?))",
      );
      params.push(
        options.node.type,
        options.node.id,
        options.node.type,
        options.node.id,
      );
    }
    if (options.relation !== undefined) {
      clauses.push("relation = ?");
      params.push(options.relation);
    }
    if (options.includeDeleted !== true) {
      clauses.push("deleted_at IS NULL");
    }
    const where = clauses.length > 0 ? ` WHERE ${clauses.join(" AND ")}` : "";
    const rows = this.#db
      .prepare(`SELECT data FROM edges${where} ORDER BY id`)
      .all(...params) as Row[];
    return rows.map((row) => JSON.parse(row.data) as MemoryEdge);
  }

  connectionExplanation(
    from: MemoryNodeRef,
    to: MemoryNodeRef,
    ownerId: string,
    maxDepth = 3,
  ): ReturnType<typeof explainConnection> {
    const edges = this.listEdges({ ownerId, includeDeleted: false });
    return explainConnection(edges, from, to, maxDepth);
  }

  /**
   * `#165`: the rows carry their owner now, so the search scopes on the row
   * itself. The old predicate walked `edges` because `fragments` and `ideas` had
   * no owner column (#198) and answered nothing for a node whose edges were never
   * written; that workaround is gone.
   */
  searchMemory(
    query: string,
    ownerId: string,
    options: { limit?: number } = {},
  ): MemorySearchHit[] {
    const term = query.trim().toLowerCase();
    if (term === "") return [];
    const owner = requireOwner(ownerId);
    const limit = Math.max(1, Math.min(100, Math.trunc(options.limit ?? 20)));
    const fragmentRows = this.#db
      .prepare(
        "SELECT data FROM fragments WHERE owner_id = ? AND deleted_at IS NULL ORDER BY id",
      )
      .all(owner) as Row[];
    const ideaRows = this.#db
      .prepare("SELECT data FROM ideas WHERE owner_id = ? ORDER BY id")
      .all(owner) as Row[];

    const hits: MemorySearchHit[] = [
      ...fragmentRows
        .map((row) => this.#decode<Fragment>(row.data))
        .filter((fragment) => fragment.content.toLowerCase().includes(term))
        .map((fragment) => ({
          type: "fragment" as const,
          id: fragment.id,
          label: fragment.content.slice(0, 80),
        })),
      ...ideaRows
        .map((row) => this.#decode<Idea>(row.data))
        .filter(
          (idea) =>
            idea.title.toLowerCase().includes(term) ||
            idea.one_liner.toLowerCase().includes(term),
        )
        .map((idea) => ({
          type: "idea" as const,
          id: idea.id,
          label: idea.title || idea.one_liner,
        })),
    ];
    hits.sort((a, b) =>
      `${a.type}:${a.id}`.localeCompare(`${b.type}:${b.id}`),
    );
    return hits.slice(0, limit);
  }

  exportMemory(options: { ownerId: string; now?: string }): MemoryExport {
    const ownerId = requireOwner(options.ownerId);
    const edges = this.listEdges({ ownerId });
    const nodes = new Map<string, MemoryNodeRef>();
    for (const edge of edges) {
      for (const ref of [edge.from, edge.to]) {
        nodes.set(`${ref.type}:${ref.id}`, ref);
      }
    }
    return {
      schema_version: "1.0.0",
      exported_at: options.now ?? new Date().toISOString(),
      owner_id: ownerId,
      nodes: [...nodes.entries()]
        .sort(([a], [b]) => a.localeCompare(b))
        .map(([, ref]) => ref),
      edges,
    };
  }

  importMemory(
    document: unknown,
    options: { ownerId?: string } = {},
  ): MemoryImportResult {
    if (!isRecord(document)) {
      throw memoryImportError("document", "memory export must be a JSON object");
    }
    const expectedFields = [
      "edges",
      "exported_at",
      "nodes",
      "owner_id",
      "schema_version",
    ];
    const fields = Object.keys(document).sort();
    if (
      fields.length !== expectedFields.length ||
      fields.some((field, index) => field !== expectedFields[index])
    ) {
      throw memoryImportError(
        "shape",
        "memory export must contain exactly schema_version, exported_at, owner_id, nodes and edges",
      );
    }
    if (document.schema_version !== "1.0.0") {
      throw memoryImportError(
        "schema_version",
        `unsupported memory export schema_version: ${JSON.stringify(document.schema_version)}`,
      );
    }
    if (
      typeof document.exported_at !== "string" ||
      Number.isNaN(Date.parse(document.exported_at))
    ) {
      throw memoryImportError(
        "exported_at",
        "memory export exported_at must be an ISO-8601 timestamp",
      );
    }
    if (
      typeof document.owner_id !== "string" ||
      document.owner_id.trim() === ""
    ) {
      throw memoryImportError(
        "owner_id",
        "memory export owner_id must be a non-empty string",
      );
    }
    const owner = document.owner_id.trim();
    if (options.ownerId !== undefined) {
      const requested = options.ownerId.trim();
      if (requested === "") {
        throw memoryImportError(
          "target_owner",
          "target owner must be a non-empty string",
        );
      }
      if (requested !== owner) {
        throw new MemoryImportError(
          "MEMORY_IMPORT_OWNER_MISMATCH",
          `memory export belongs to ${owner}, not ${requested}`,
          { owner_id: owner, requested_owner_id: requested },
        );
      }
    }
    if (!Array.isArray(document.nodes)) {
      throw memoryImportError("nodes", "memory export nodes must be an array");
    }
    if (!Array.isArray(document.edges)) {
      throw memoryImportError("edges", "memory export edges must be an array");
    }
    const nodes: MemoryNodeRef[] = [];
    for (const [index, value] of document.nodes.entries()) {
      const node = parseNodeRef(value);
      if (node === null) {
        throw memoryImportError(
          "node",
          `memory export nodes[${String(index)}] is not a node reference`,
          { index },
        );
      }
      nodes.push(node);
    }
    const edges: MemoryEdge[] = [];
    for (const [index, value] of document.edges.entries()) {
      try {
        assertValid("edge", value);
      } catch (error) {
        throw memoryImportError(
          "edge_schema",
          `memory export edges[${String(index)}] failed edge validation: ${error instanceof Error ? error.message : String(error)}`,
          { index },
        );
      }
      const edge = value as MemoryEdge;
      if (edge.owner_id !== owner) {
        throw memoryImportError(
          "edge_owner",
          `memory export edges[${String(index)}] belongs to ${edge.owner_id}, not ${owner}`,
          { index, owner_id: edge.owner_id },
        );
      }
      edges.push(edge);
    }
    const expectedNodes = memoryEndpoints(edges);
    const nodesMatch =
      nodes.length === expectedNodes.length &&
      nodes.every((node, index) => {
        const expected = expectedNodes[index]!;
        return node.type === expected.type && node.id === expected.id;
      });
    if (!nodesMatch) {
      throw memoryImportError(
        "nodes",
        "memory export nodes must equal the sorted unique endpoints of its edges",
      );
    }

    let imported = 0;
    let skipped = 0;
    let conflicts = 0;
    this.#atomic(() => {
      for (const edge of edges) {
        const existingRow = this.#db
          .prepare("SELECT data FROM edges WHERE id = ?")
          .get(edge.id) as Row | undefined;
        if (existingRow === undefined) {
          this.putEdge(edge);
          imported += 1;
          continue;
        }
        const existing = parse<MemoryEdge>(existingRow);
        if (
          existing !== null &&
          memoryEdgeContent(existing) === memoryEdgeContent(edge)
        ) {
          skipped += 1;
        } else {
          conflicts += 1;
        }
      }
    });
    return { owner_id: owner, imported, skipped, conflicts };
  }

  deleteFragment(
    id: string,
    ownerId: string,
    options: { policy?: "block" | "mark"; now?: string } = {},
  ): DeleteFragmentResult {
    const owner = requireOwner(ownerId);
    const row = this.#db
      .prepare("SELECT deleted_at FROM fragments WHERE id = ? AND owner_id = ?")
      .get(id, owner) as { deleted_at: string | null } | undefined;
    if (!row || row.deleted_at !== null) {
      return { deleted: false, reason: "not_found", orphanedIdeas: [] };
    }

    const orphanedIdeas = this.listIdeas(owner)
      .filter((idea) => idea.fragment_ids?.includes(id) === true)
      .map((idea) => idea.id)
      .sort();
    const policy = options.policy ?? "block";
    if (policy === "block" && orphanedIdeas.length > 0) {
      return { deleted: false, reason: "in_use", orphanedIdeas };
    }

    const now = options.now ?? new Date().toISOString();
    this.#db.exec("BEGIN");
    try {
      this.#db
        .prepare("UPDATE fragments SET deleted_at = ? WHERE id = ? AND owner_id = ?")
        .run(now, id, owner);
      for (const edge of this.listEdges({
        ownerId: owner,
        node: { type: "fragment", id },
        includeDeleted: false,
      })) {
        this.putEdge({ ...edge, deleted_at: now });
      }
      this.appendEvent(
        "fragment.deleted",
        id,
        owner,
        { orphaned_ideas: orphanedIdeas, policy: "mark" },
        now,
      );
      this.#db.exec("COMMIT");
    } catch (error) {
      this.#db.exec("ROLLBACK");
      throw error;
    }

    return { deleted: true, orphanedIdeas };
  }

  // --- usage ---------------------------------------------------------------

  /**
   * Append one priced call. One row per call: `totals` is the sum, so a
   * reconciled correction is a new row with a compensating cost, never an
   * update of history.
   */
  record(usage: UsageRecord): void {
    // A type is not a runtime check: a URL-shaped host or a fractional seed
    // would be stored as an identity claim the row cannot back, so the store
    // refuses it rather than persisting it (#334 review, port contract).
    if (usage.provider_host !== undefined) {
      const host = usage.provider_host;
      if (host.trim() === "" || /[/?#@\s]/.test(host)) {
        throw new TypeError(
          `provider_host must be a host, not a URL or a query: got ${JSON.stringify(host)}`,
        );
      }
    }
    if (
      usage.seed !== undefined &&
      usage.seed !== null &&
      !Number.isInteger(usage.seed)
    ) {
      throw new TypeError(`seed must be a whole number, got ${usage.seed}`);
    }
    const id = newId("use");
    this.#db
      .prepare(
        "INSERT INTO model_usage (id, job_id, model, prompt_tokens, completion_tokens, cost_cny, at, outcome, provider_host, seed) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
      )
      .run(
        id,
        usage.job_id,
        usage.model,
        usage.prompt_tokens,
        usage.completion_tokens,
        usage.cost_cny,
        usage.at,
        usage.outcome ?? "accepted",
        usage.provider_host ?? "unknown",
        usage.seed ?? null,
      );
  }

  /**
   * Store a content snapshot (#174). Content addressed: the same content is
   * stored once, whatever URL it came from, and the row is refused on read if
   * its content stops hashing to its key.
   */
  putSnapshot(snapshot: ContentSnapshot): ContentSnapshot {
    this.#db
      .prepare(
        "INSERT OR IGNORE INTO snapshots (hash, content, url, title, fetched_at) VALUES (?, ?, ?, ?, ?)",
      )
      .run(
        snapshot.hash,
        snapshot.content,
        snapshot.url,
        snapshot.title ?? null,
        snapshot.fetched_at,
      );
    const stored = this.getSnapshot(snapshot.hash);
    if (!stored) {
      throw new Error(`snapshot ${snapshot.hash} was not stored`);
    }
    return stored;
  }

  /**
   * Read a snapshot and re-check it: `sha256(content)` must still be the key it
   * was stored under, or the read fails with `SNAPSHOT_HASH_MISMATCH` (#174).
   */
  getSnapshot(hash: string): ContentSnapshot | null {
    const row = this.#db
      .prepare(
        "SELECT content, url, title, fetched_at FROM snapshots WHERE hash = ?",
      )
      .get(hash) as Record<string, unknown> | undefined;
    if (!row) return null;
    const content = String(row.content);
    const actual = hashContent(content);
    if (actual !== hash) {
      throw new SnapshotIntegrityError(hash, actual);
    }
    return {
      hash,
      content,
      url: String(row.url),
      title:
        row.title === null || row.title === undefined ? null : String(row.title),
      fetched_at: String(row.fetched_at),
    };
  }

  /** Every stored snapshot hash, oldest first (#174). */
  listSnapshotHashes(): string[] {
    const rows = this.#db
      .prepare("SELECT hash FROM snapshots ORDER BY fetched_at ASC, hash ASC")
      .all() as Array<Record<string, unknown>>;
    return rows.map((row) => String(row.hash));
  }

  /**
   * Every priced call, oldest first, with the identity the row carries (#180).
   * A row written before the columns existed reads `provider_host: "unknown"`
   * and `seed: null`, which is what "not recorded" has to look like if it is
   * not to be confused with a real host or seed.
   */
  listModelUsage(query: UsageQuery = {}): UsageRow[] {
    const clauses: string[] = [];
    const values: string[] = [];
    if (query.jobId !== undefined) {
      clauses.push("job_id = ?");
      values.push(query.jobId);
    }
    if (query.day !== undefined) {
      clauses.push("substr(at, 1, 10) = ?");
      values.push(query.day);
    }
    const where = clauses.length > 0 ? ` WHERE ${clauses.join(" AND ")}` : "";
    const rows = this.#db
      .prepare(
        `SELECT id, job_id, model, prompt_tokens, completion_tokens, cost_cny, at, outcome, provider_host, seed FROM model_usage${where} ORDER BY at ASC, id ASC`,
      )
      .all(...values) as Array<Record<string, unknown>>;
    return rows.map((row) => ({
      id: String(row.id),
      job_id: String(row.job_id),
      model: String(row.model),
      prompt_tokens: Number(row.prompt_tokens),
      completion_tokens: Number(row.completion_tokens),
      cost_cny: Number(row.cost_cny),
      at: String(row.at),
      outcome: String(row.outcome) as UsageOutcome,
      provider_host: String(row.provider_host ?? "unknown"),
      seed: row.seed === null || row.seed === undefined ? null : Number(row.seed),
    }));
  }

  totals(query: UsageQuery = {}): UsageTotals {
    const clauses: string[] = [];
    const values: string[] = [];
    if (query.jobId !== undefined) {
      clauses.push("job_id = ?");
      values.push(query.jobId);
    }
    if (query.day !== undefined) {
      clauses.push("substr(at, 1, 10) = ?");
      values.push(query.day);
    }
    const where = clauses.length > 0 ? ` WHERE ${clauses.join(" AND ")}` : "";
    const row = this.#db
      .prepare(
        `SELECT COUNT(*) AS calls, COALESCE(SUM(prompt_tokens), 0) AS prompt_tokens, COALESCE(SUM(completion_tokens), 0) AS completion_tokens, COALESCE(SUM(cost_cny), 0) AS cost_cny FROM model_usage${where}`,
      )
      .get(...values) as
      | {
          calls: number;
          prompt_tokens: number;
          completion_tokens: number;
          cost_cny: number;
        }
      | undefined;
    return {
      calls: Number(row?.calls ?? 0),
      prompt_tokens: Number(row?.prompt_tokens ?? 0),
      completion_tokens: Number(row?.completion_tokens ?? 0),
      cost_cny: Number(row?.cost_cny ?? 0),
    };
  }

  /** CNY already spent for a job or UTC day; the adapter's budget guard. */
  spent(query: UsageQuery = {}): number {
    return this.totals(query).cost_cny;
  }

  // --- events --------------------------------------------------------------

  appendEvent(
    type: string,
    subject: string,
    ownerId: string,
    data: unknown = {},
    at = new Date().toISOString(),
  ): string {
    const owner = requireOwner(ownerId);
    const id = newId("evt");
    this.#db
      .prepare(
        "INSERT INTO events (id, at, type, subject, data, owner_id) VALUES (?, ?, ?, ?, ?, ?)",
      )
      .run(id, at, type, subject, this.#encode(data), owner);
    return id;
  }

  listEvents(
    ownerId: string,
    subject?: string,
  ): Array<{
    id: string;
    at: string;
    type: string;
    subject: string;
    data: unknown;
  }> {
    const owner = requireOwner(ownerId);
    const rows = (subject
      ? this.#db
          .prepare(
            "SELECT id, at, type, subject, data FROM events WHERE owner_id = ? AND subject = ? ORDER BY at",
          )
          .all(owner, subject)
      : this.#db
          .prepare("SELECT id, at, type, subject, data FROM events WHERE owner_id = ? ORDER BY at")
          .all(owner)) as Array<{
      id: string;
      at: string;
      type: string;
      subject: string;
      data: string;
    }>;
    return rows.map((r) => ({ ...r, data: this.#decode<unknown>(r.data) }));
  }

  counts(ownerId: string): {
    fragments: number;
    ideas: number;
    claims: number;
    gates: number;
    briefs: number;
    constraints: number;
  } {
    const owner = requireOwner(ownerId);
    const one = (table: string): number => {
      const row = this.#db
        .prepare(`SELECT COUNT(*) AS n FROM ${table} WHERE owner_id = ?`)
        .get(owner) as { n: number } | undefined;
      return row?.n ?? 0;
    };
    return {
      fragments: one("fragments"),
      ideas: one("ideas"),
      claims: one("claims"),
      gates: one("gates"),
      briefs: one("briefs"),
      constraints: one("constraint_states"),
    };
  }

  // --- audit retention ------------------------------------------------------

  /**
   * The read path: what window is in force, and which types it may ever touch.
   * Reading it never deletes anything.
   */
  auditRetention(options: { windowDays?: number; configured?: boolean } = {}): AuditRetentionReport {
    const windowDays = options.windowDays ?? AUDIT_RETENTION_DAYS_DEFAULT;
    // `auditCutoff` owns the window's whole validity contract, so a window this
    // store would refuse to purge with is refused here as well, not only where
    // the environment value is parsed (#283).
    const cutoff = auditCutoff(windowDays);
    const purgeable = purgeableTypes(false);
    // `retained_types` is what this store actually holds and a purge would never
    // select because the type is on neither list. Evidence types are a category
    // of their own (#473), so they are named in `evidence_types` instead. Reading
    // the constants alone would omit an adapter-invented type and describe a
    // store that does not exist.
    const present = (
      this.#db.prepare("SELECT DISTINCT type FROM events ORDER BY type").all() as unknown as {
        type: string;
      }[]
    ).map((row) => row.type);
    return {
      window_days: windowDays,
      configured: options.configured === true,
      purge: "off",
      cutoff,
      purgeable_types: purgeable,
      retained_types: unclassifiedTypes(present, purgeable),
      evidence_types: [...EVIDENCE_EVENT_TYPES],
    };
  }

  /**
   * Rows that a purge would delete right now: older than `before`, and of a type
   * the allowlist covers. Read-only.
   *
   * `at` is caller-supplied text and the column is TEXT, so comparing it to the
   * cutoff as strings would order instants by their spelling: an event at
   * `2026-09-02T22:00:00.000-05:00` is an hour *after* a
   * `2026-09-03T00:00:00.000Z` cutoff and sorts before it. `julianday()` compares
   * moments; an `at` it cannot parse yields NULL, which does not match `<`, so a
   * malformed timestamp is retained rather than purged (fail-closed).
   */
  listPurgeable(
    ownerId: string,
    options: { before: string; includeEvidence?: boolean },
  ): AuditPurgeRow[] {
    const owner = requireOwner(ownerId);
    const types = purgeableTypes(options.includeEvidence === true);
    const placeholders = types.map(() => "?").join(", ");
    return this.#db
      .prepare(
        `SELECT id, at, type, subject FROM events
         WHERE owner_id = ? AND julianday(at) < julianday(?) AND type IN (${placeholders})
         ORDER BY at, id`,
      )
      .all(owner, options.before, ...types) as unknown as AuditPurgeRow[];
  }

  /**
   * Delete the events a purge selects and the outbox copy of each, in one
   * `transaction()`: a deleted event and the payload that proved it go together
   * or not at all. No foreign key cascades, so the delivery row is deleted
   * explicitly — by `event_id`, the column that means "the event this payload
   * proves", because `outbox.id = event_id` is only `enqueueOutbox()`'s
   * convention and the schema declares the two columns independently.
   * `delivered_at` is not consulted, because an acked row describes a purged
   * event no less than a pending one (#283).
   *
   * `dryRun` reports the same selection and deletes nothing. This is the only
   * destructive path in the store: nothing calls it on open, and no timer or
   * daemon exists, so a window never expires by itself.
   */
  purgeAuditEvents(
    ownerId: string,
    options: { windowDays?: number; dryRun?: boolean; includeEvidence?: boolean } = {},
  ): AuditPurgeReport {
    const owner = requireOwner(ownerId);
    const windowDays = options.windowDays ?? AUDIT_RETENTION_DAYS_DEFAULT;
    const includeEvidence = options.includeEvidence === true;
    const dryRun = options.dryRun === true;
    const cutoff = auditCutoff(windowDays);
    const purgeable = purgeableTypes(includeEvidence);
    // Report the store as it is at call time, before any delete moves it.
    const present = (
      this.#db
        .prepare("SELECT DISTINCT type FROM events WHERE owner_id = ? ORDER BY type")
        .all(owner) as unknown as {
        type: string;
      }[]
    ).map((row) => row.type);
    const rows = this.listPurgeable(owner, { before: cutoff, includeEvidence });
    const byType: Record<string, number> = {};
    for (const row of rows) {
      byType[row.type] = (byType[row.type] ?? 0) + 1;
    }
    let deleted = 0;
    if (!dryRun && rows.length > 0) {
      const placeholders = purgeable.map(() => "?").join(", ");
      this.transaction(() => {
        // The payload first, then the row it describes; both stay in this transaction.
        // `listPurgeable`'s predicate binds one variable per type, never per row (#777).
        this.#db
          .prepare(`DELETE FROM outbox WHERE event_id IN (SELECT id FROM events
            WHERE owner_id = ? AND julianday(at) < julianday(?) AND type IN (${placeholders}))`)
          .run(owner, cutoff, ...purgeable);
        const result = this.#db
          .prepare(`DELETE FROM events
            WHERE owner_id = ? AND julianday(at) < julianday(?) AND type IN (${placeholders})`)
          .run(owner, cutoff, ...purgeable);
        deleted = Number(result.changes ?? 0);
      });
    }
    return {
      window_days: windowDays,
      cutoff,
      dry_run: dryRun,
      include_evidence: includeEvidence,
      by_type: byType,
      would_delete: rows.length,
      deleted,
      purgeable_types: purgeable,
      retained_types: unclassifiedTypes(present, purgeable),
    };
  }

  /**
   * Record that this event still has to be delivered. Call it inside the same
   * `transaction()` as the state write, so "state saved, delivery forgotten"
   * cannot happen (#159).
   */
  enqueueOutbox(
    eventId: string,
    type: string,
    subject: string,
    payload: unknown,
    at = new Date().toISOString(),
  ): string {
    // The row's id is its event id: one delivery row per event, and enqueuing
    // the same event twice is a no-op rather than a second delivery.
    this.#db
      .prepare(
        `INSERT INTO outbox (id, event_id, type, subject, payload, created_at, delivered_at)
         VALUES (?, ?, ?, ?, ?, ?, NULL)
         ON CONFLICT(id) DO NOTHING`,
      )
      .run(eventId, eventId, type, subject, this.#encode(payload), at);
    return eventId;
  }

  /**
   * Hand out one batch of undelivered rows. It deliberately does **not** mark
   * them delivered: delivery happens after this returns, so a process that dies
   * in between must see the row again rather than lose it. Call `ackOutbox()`
   * once the batch really left (#159).
   *
   * The trade is at-least-once: a caller that never acks drains the same rows
   * again. That is visible, and it is the safer failure.
   */
  drainOutbox(limit = 100): OutboxDelivery[] {
    if (!Number.isInteger(limit) || limit < 0) {
      throw new RangeError(`limit must be a non-negative integer: ${String(limit)}`);
    }
    const rows = this.#db
      .prepare(
        `SELECT id, event_id, type, subject, payload, created_at FROM outbox
         WHERE delivered_at IS NULL ORDER BY created_at, id LIMIT ?`,
      )
      .all(limit) as Array<{
      id: string;
      event_id: string;
      type: string;
      subject: string;
      payload: string;
      created_at: string;
    }>;
    return rows.map((row) => ({
      id: row.id,
      event_id: row.event_id,
      type: row.type,
      subject: row.subject,
      payload: this.#decode<unknown>(row.payload),
      created_at: row.created_at,
    }));
  }

  /**
   * Mark a delivered batch as sent, in one transaction. Ids that were already
   * marked, or never existed, are counted out of the return value instead of
   * throwing: a retried ack must not fail the process that just delivered.
   */
  ackOutbox(ids: readonly string[], at = new Date().toISOString()): number {
    if (ids.length === 0) return 0;
    return this.transaction(() => {
      const mark = this.#db.prepare(
        "UPDATE outbox SET delivered_at = ? WHERE id = ? AND delivered_at IS NULL",
      );
      let marked = 0;
      for (const id of ids) {
        const result = mark.run(at, id);
        marked += Number(result.changes ?? 0);
      }
      return marked;
    });
  }

  /**
   * Run `fn` as one `BEGIN IMMEDIATE` transaction: every write inside it
   * commits together or not at all.
   *
   * The callback is synchronous on purpose. Wrapping an `await` in a
   * transaction would hold the write lock across the network, so callers wrap
   * only the write block that follows their `await` (#159).
   *
   * Nesting is rejected with `STORE_TX_NESTED` instead of opening a second
   * transaction: SQLite would reject the second `BEGIN` anyway, but with a
   * message that does not say which call was wrong.
   *
   * Appended after the retention read path so the `docs/invariants.md` line pins
   * above it do not move.
   */
  /**
   * Run `fn` in the caller's open transaction when there is one, and open one
   * otherwise. `transaction()` itself refuses nesting on purpose; this is the
   * internal join for a method that must be atomic on its own *and* inside a
   * larger write block (#160's `putIdea` = head + version row).
   */
  #atomic(fn: () => void): void {
    if (OPEN_TRANSACTIONS.has(this)) {
      fn();
      return;
    }
    this.transaction(() => {
      fn();
    });
  }

  transaction<T>(fn: () => T & Sync<T>): T {
    const shape = Object.prototype.toString.call(fn);
    const constructorName = (fn as { constructor?: { name?: string } }).constructor?.name;
    const isAsync =
      shape === "[object AsyncFunction]" ||
      constructorName === "AsyncFunction" ||
      shape === "[object AsyncGeneratorFunction]" ||
      constructorName === "AsyncGeneratorFunction";
    const isGenerator =
      shape === "[object GeneratorFunction]" || constructorName === "GeneratorFunction";
    if (isAsync) {
      // Refused *before* BEGIN: an async callback suspends at its first await,
      // so a check after fn() ran would roll back an empty transaction and let
      // the continuation autocommit its writes outside the lock.
      throw storeTxError(
        "transaction() does not accept an async callback: await before the write block",
      );
    }
    if (isGenerator) {
      // Same class: a generator body has not run when fn() returns, so COMMIT
      // would fire on an empty transaction and the writes land on iteration.
      throw storeTxError(
        "transaction() does not accept a generator callback: run the write block directly",
      );
    }
    if (OPEN_TRANSACTIONS.has(this)) {
      const error = new Error(
        "transaction() is already open; nested transactions are not supported",
      ) as Error & { code: string };
      error.code = "STORE_TX_NESTED";
      throw error;
    }
    this.#db.exec("BEGIN IMMEDIATE");
    OPEN_TRANSACTIONS.add(this);
    try {
      const result = fn();
      // Second net for plain-JS callers: a returned pending value means the body
      // deferred its writes, so COMMIT below would fire first. Test the duck type,
      // not `instanceof Promise`, because a custom thenable is not a Promise and
      // would otherwise commit the empty transaction and write outside the lock.
      if (isThenable(result)) {
        throw storeTxError(
          "transaction() does not accept a thenable-returning callback: await before the write block",
        );
      }
      this.#db.exec("COMMIT");
      return result;
    } catch (error) {
      try {
        this.#db.exec("ROLLBACK");
      } catch {
        // The caller's error is the one worth seeing; a failed rollback does
        // not get to replace it.
      }
      throw error;
    } finally {
      OPEN_TRANSACTIONS.delete(this);
    }
  }

  // --- principals and API tokens (#164) ------------------------------------

  /**
   * Store one principal. An update keeps `created_at`: the row's age is a fact
   * about when the identity was first written, not about the last edit.
   */
  putPrincipal(principal: Principal): void {
    assertPrincipalKind(principal.kind);
    const scopes = normaliseScopes(principal.scopes ?? []);
    this.#db
      .prepare(
        `INSERT INTO principals (id, kind, owner_id, scopes, created_at)
         VALUES (?, ?, ?, ?, ?)
         ON CONFLICT(id) DO UPDATE SET
           kind = excluded.kind,
           owner_id = excluded.owner_id,
           scopes = excluded.scopes`,
      )
      .run(
        principal.id,
        principal.kind,
        principal.ownerId,
        JSON.stringify(scopes),
        principal.createdAt ?? new Date().toISOString(),
      );
  }

  getPrincipal(id: string): Principal | null {
    const row = this.#db
      .prepare("SELECT id, kind, owner_id, scopes, created_at FROM principals WHERE id = ?")
      .get(id) as PrincipalRow | undefined;
    return row === undefined ? null : rowToPrincipal(row);
  }

  /**
   * Store a bearer token as a salted SHA-256 verifier. The plaintext is never
   * written: `prefix` is a non-secret lookup key, `salt` makes two identical
   * tokens hash differently, and `hash` is the only comparison value. The
   * entropy floor is enforced here as well as at startup, so a direct store
   * caller cannot create the weak credential the API refuses.
   */
  putToken(input: {
    principalId: string;
    token: string;
    at?: string;
    id?: string;
  }): ApiTokenIssued {
    assertStrongToken(input.token);
    if (this.getPrincipal(input.principalId) === null) {
      throw new PrincipalError(
        "PRINCIPAL_INVALID",
        `no principal ${JSON.stringify(input.principalId)} to issue a token for`,
      );
    }
    const id = input.id ?? newId("tok");
    const salt = randomBytes(16).toString("hex");
    const hash = tokenHash(salt, input.token);
    const prefix = input.token.slice(0, TOKEN_PREFIX_LENGTH);
    this.#db
      .prepare(
        `INSERT INTO api_tokens
           (id, principal_id, prefix, salt, hash, created_at, last_used_at, revoked_at)
         VALUES (?, ?, ?, ?, ?, ?, NULL, NULL)`,
      )
      .run(id, input.principalId, prefix, salt, hash, input.at ?? new Date().toISOString());
    return { id, prefix };
  }

  /**
   * Issue a replacement token and revoke every active token for the principal
   * in the same transaction. A rotation that left the old secret usable would
   * be a new credential, not a rotation.
   */
  rotateToken(input: {
    principalId: string;
    token: string;
    at?: string;
    id?: string;
  }): ApiTokenIssued {
    const at = input.at ?? new Date().toISOString();
    return this.transaction(() => {
      this.#db
        .prepare(
          "UPDATE api_tokens SET revoked_at = ? WHERE principal_id = ? AND revoked_at IS NULL",
        )
        .run(at, input.principalId);
      return this.putToken({ ...input, at });
    });
  }

  /**
   * Resolve a presented token to its principal, or `null`.
   *
   * Lookup is by the non-secret prefix, then every candidate hash is compared
   * with `timingSafeEqual`; a mismatch in length is skipped rather than passed
   * to a function that throws. The loop does not stop at the first match, so a
   * caller cannot learn a token's position in the candidate set from timing.
   * A revoked token is not a candidate at all.
   */
  findToken(token: string): ApiTokenMatch | null {
    const prefix = token.slice(0, TOKEN_PREFIX_LENGTH);
    const rows = this.#db
      .prepare(
        `SELECT id, principal_id, prefix, salt, hash, created_at, last_used_at, revoked_at
         FROM api_tokens
         WHERE prefix = ? AND revoked_at IS NULL`,
      )
      .all(prefix) as unknown as Array<{
      id: string;
      principal_id: string;
      prefix: string;
      created_at: string;
      last_used_at: string | null;
      revoked_at: string | null;
      salt: string;
      hash: string;
    }>;
    let match: (typeof rows)[number] | null = null;
    for (const row of rows) {
      const computed = Buffer.from(tokenHash(row.salt, token), "hex");
      const stored = Buffer.from(row.hash, "hex");
      if (computed.length !== stored.length) continue;
      if (timingSafeEqual(computed, stored)) match ??= row;
    }
    if (match === null) return null;
    const principal = this.getPrincipal(match.principal_id);
    if (principal === null) return null;
    return {
      token: {
        id: match.id,
        principalId: match.principal_id,
        prefix: match.prefix,
        createdAt: match.created_at,
        lastUsedAt: match.last_used_at,
        revokedAt: match.revoked_at,
      },
      principal,
    };
  }

  markTokenUsed(id: string, at = new Date().toISOString()): void {
    this.#db.prepare("UPDATE api_tokens SET last_used_at = ? WHERE id = ?").run(at, id);
  }

  /** Revoke one token. The row is kept so the audit trail can name it. */
  revokeToken(id: string, at = new Date().toISOString()): boolean {
    return this.revokeTokenById(id, at);
  }

  /**
   * Revoke one token by its row id. This is the owner-facing handle: the id is
   * what `listTokens` returns, so a leaked credential can be retired without
   * ever handling the secret again.
   */
  revokeTokenById(id: string, at = new Date().toISOString()): boolean {
    const result = this.#db
      .prepare("UPDATE api_tokens SET revoked_at = ? WHERE id = ? AND revoked_at IS NULL")
      .run(at, id);
    return Number(result.changes) === 1;
  }

  /**
   * List token rows, optionally for one owner. The row names the principal, its
   * owner and kind, and the timestamps; it never carries the token, its prefix,
   * `salt` or `hash`, so a listing is safe to print, log or paste into a report.
   * Revoked rows are included, which is what makes revocation auditable.
   */
  listTokens(ownerId?: string): ApiTokenListEntry[] {
    const select = `SELECT t.id, t.principal_id, t.created_at, t.last_used_at, t.revoked_at,
                           p.owner_id, p.kind
                      FROM api_tokens t
                      JOIN principals p ON p.id = t.principal_id`;
    const order = "ORDER BY t.created_at ASC, t.id ASC";
    const rows = (
      ownerId === undefined
        ? this.#db.prepare(`${select} ${order}`).all()
        : this.#db.prepare(`${select} WHERE p.owner_id = ? ${order}`).all(ownerId)
    ) as unknown as ApiTokenListRow[];
    return rows.map((row) => {
      assertPrincipalKind(row.kind);
      return {
        id: row.id,
        principalId: row.principal_id,
        ownerId: row.owner_id,
        kind: row.kind,
        createdAt: row.created_at,
        lastUsedAt: row.last_used_at,
        revokedAt: row.revoked_at,
      };
    });
  }

  /**
   * `#582`: retained media blobs follow the same posture as the rows. `true`
   * once a data key is open, so the CLI knows whether it can seal a capture.
   */
  hasDataKey(): boolean {
    return this.#cipher !== null;
  }

  /**
   * `#582`: seal a blob under the store's DEK. The envelope is the same `v1:`
   * string the row encoder writes. `openBlob` checks the envelope shape (#686)
   * before decrypting; `isSealed` stays the prefix-only row dispatch.
   */
  sealBlob(plaintext: Buffer): Buffer {
    if (this.#cipher === null) {
      throw new StoreCryptoError(
        "ENC_KEY_MISSING",
        "sealing a media blob needs an open store key; set LATENT_STORE_KEK first",
      );
    }
    return Buffer.from(sealBytes(this.#cipher.dek, plaintext), "utf8");
  }

  /**
   * `#582`: the read half. A sealed blob with no key is refused rather than
   * returned, and a tampered one throws `DECRYPT_FAILED`; neither path ever
   * hands the caller ciphertext.
   */
  openBlob(stored: Buffer): Buffer {
    if (this.#cipher === null) {
      throw new StoreCryptoError(
        "ENC_KEY_MISSING",
        "this media blob is sealed but the store opened without a key",
      );
    }
    return openBytes(this.#cipher.dek, stored.toString("utf8"));
  }
}

/**
 * Stores with an open transaction. A module-level `WeakSet` rather than a class
 * field, so that adding the primitive moves no line inside the class.
 */
const OPEN_TRANSACTIONS = new WeakSet<Store>();

/**

 * The audit-event retention window, in days.
 *
 * This constant is the single definition of the number. `docs/security.md:231-232`
 * calls the 90-day default "part of the planned retention policy, not a running
 * timer" — this card is where that number is proposed and implemented, so the doc
 * sentence only becomes true once this lands.
 *
 * Nothing purges by itself: no timer, no startup hook. `Store.purgeAuditEvents`
 * is the only destructive path, and it runs only when a caller asks.
 */
export const AUDIT_RETENTION_DAYS_DEFAULT = 90;

/**
 * The largest window a caller may configure. Beyond this the cutoff arithmetic
 * leaves the `Date` range and `auditCutoff` would throw a bare `RangeError`
 * instead of an `AuditRetentionError`, so the bound is enforced both where an
 * environment value enters and where a cutoff is computed.
 */
export const AUDIT_RETENTION_DAYS_MAX = 36500;

/**
 * Event types a purge may delete once they are older than the window. A type that
 * is not listed here is retained forever, and a new event type is opted in by
 * editing this list — never by default.
 */
export const PURGEABLE_EVENT_TYPES = [
  "fragment.captured",
  "idea.developed",
  "assumption.decided",
  "constraint.answered",
  "brief.compiled",
] as const;

/**
 * Evidence-bearing event types. Deleting one of these removes the record that a
 * decision or a refusal rests on, so they are kept unless the caller passes
 * `includeEvidence` (`--include-evidence` on the CLI) and says so out loud.
 *
 * `reconstruction.*` are here because the accept/keep rate is computed from them:
 * they are the numerator and the denominator, and the show/edit rows are the
 * decision record that says which variant a person saw (#473).
 */
export const EVIDENCE_EVENT_TYPES = [
  "gate.decided",
  "biosafety.refused",
  "reconstruction.shown",
  "reconstruction.accepted",
  "reconstruction.edited",
  "reconstruction.kept",
  "reconstruction.deleted",
] as const;

export class AuditRetentionError extends Error {}

export interface AuditRetentionReport {
  window_days: number;
  /** True when the window came from the environment; false means the default. */
  configured: boolean;
  /** Always "off" today: no timer, no daemon and no startup purge exist. */
  purge: "off" | "on";
  cutoff: string;
  /** Event types a purge may select once they are past the cutoff. */
  purgeable_types: string[];
  /**
   * Event types this store holds that a purge would never select because they
   * are on neither list: not purgeable, not evidence. Evidence types have their
   * own category (`evidence_types`); a type here is retained by omission. Derived
   * from `events`, not from the constants, so an adapter-invented type shows up
   * instead of vanishing.
   */
  retained_types: string[];
  /** The evidence allowlist itself, whether or not this store holds any of them. */
  evidence_types: string[];
}

export interface AuditPurgeRow {
  id: string;
  at: string;
  type: string;
  subject: string;
}

export interface AuditPurgeReport {
  window_days: number;
  cutoff: string;
  dry_run: boolean;
  include_evidence: boolean;
  by_type: Record<string, number>;
  would_delete: number;
  deleted: number;
  purgeable_types: string[];
  retained_types: string[];
}

/**
 * Reads the retention window from the environment in exactly one place.
 * `configured` says whether a human set it, so the CLI can report "default"
 * instead of implying a policy somebody chose.
 */
export function auditRetentionDays(
  env: Record<string, string | undefined> = process.env,
): { windowDays: number; configured: boolean } {
  const raw = env.LATENT_AUDIT_RETENTION_DAYS;
  if (raw === undefined || raw.trim() === "") {
    return { windowDays: AUDIT_RETENTION_DAYS_DEFAULT, configured: false };
  }
  const parsed = Number(raw);
  if (!Number.isInteger(parsed) || parsed <= 0 || parsed > AUDIT_RETENTION_DAYS_MAX) {
    throw new AuditRetentionError(
      `LATENT_AUDIT_RETENTION_DAYS must be a positive whole number of days, at most ${AUDIT_RETENTION_DAYS_MAX}, got ${JSON.stringify(raw)}`,
    );
  }
  return { windowDays: parsed, configured: true };
}

/**
 * The instant before which an event counts as past the window.
 *
 * This is the one place the window is validated, so every entry point that
 * accepts a caller-supplied `windowDays` — `Store.auditRetention`,
 * `Store.purgeAuditEvents` and the CLI — refuses the same values with the same
 * error. Enforcing the maximum here, not only where the environment value is
 * parsed, keeps a too-large window from surfacing later as a bare `RangeError`
 * from `toISOString` (#283).
 */
export function auditCutoff(windowDays: number, now: number = Date.now()): string {
  if (!Number.isInteger(windowDays) || windowDays <= 0 || windowDays > AUDIT_RETENTION_DAYS_MAX) {
    throw new AuditRetentionError(
      `audit retention window must be a positive whole number of days, at most ${AUDIT_RETENTION_DAYS_MAX}, got ${String(windowDays)}`,
    );
  }
  return new Date(now - windowDays * 24 * 60 * 60 * 1000).toISOString();
}

function unclassifiedTypes(present: string[], purgeable: string[]): string[] {
  const evidence: readonly string[] = EVIDENCE_EVENT_TYPES;
  return present.filter(
    (type) => !purgeable.includes(type) && !evidence.includes(type),
  );
}

function purgeableTypes(includeEvidence: boolean): string[] {
  return includeEvidence
    ? [...PURGEABLE_EVENT_TYPES, ...EVIDENCE_EVENT_TYPES]
    : [...PURGEABLE_EVENT_TYPES];
}

/**
 * The outbox is delivery bookkeeping, not a second source of truth (#159). The
 * event itself stays in `events`; an outbox row only records that this event
 * still has to be delivered. History is not backfilled: a row exists only for
 * events written after this migration ran.
 *
 * Migration 4 -> 5.
 */
const OUTBOX_SCHEMA = `
CREATE TABLE IF NOT EXISTS outbox (
  id TEXT PRIMARY KEY,
  event_id TEXT NOT NULL,
  type TEXT NOT NULL,
  subject TEXT NOT NULL,
  payload TEXT NOT NULL,
  created_at TEXT NOT NULL,
  delivered_at TEXT
);
CREATE INDEX IF NOT EXISTS idx_outbox_pending ON outbox(delivered_at, created_at);
`;

// Registered at the end of the module on purpose: `docs/invariants.md` pins
// line numbers in this file, and a migration constant inserted above them would
// shift every pin for a change that is not about them.
MIGRATIONS[MIGRATIONS.length] = OUTBOX_SCHEMA;

// #180's columns are migration 5 -> 6, so they are registered after the outbox
// (5) rather than in the literal array above: a migration inserted *before* the
// outbox would be skipped by every database that already migrated to 5, and the
// usage write would then fail on a column that never got added.
MIGRATIONS[MIGRATIONS.length] = USAGE_PROVIDER_SCHEMA;

// #174's snapshot table follows it: 6 -> 7, after the outbox for the same reason.
MIGRATIONS[MIGRATIONS.length] = SNAPSHOT_SCHEMA;

/**
 * Outcomes and idea history (#160). Both are append-only: `outcomes` has no
 * update path, and `idea_versions` keys on (idea_id, version) so a version can
 * be written once and read forever. The backfill gives every idea that predates
 * this migration exactly one row — the head version it still had — and
 * `INSERT OR IGNORE` makes a second open of the same database a no-op.
 *
 * Migration 7 -> 8.
 */
const OUTCOMES_SCHEMA = `
CREATE TABLE IF NOT EXISTS outcomes (
  id TEXT PRIMARY KEY,
  idea_id TEXT NOT NULL,
  decided_at TEXT NOT NULL,
  data TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_outcomes_idea ON outcomes(idea_id, decided_at);
CREATE TABLE IF NOT EXISTS idea_versions (
  idea_id TEXT NOT NULL,
  version INTEGER NOT NULL,
  data TEXT NOT NULL,
  PRIMARY KEY (idea_id, version)
);
`;

/**
 * `#170`: a retried POST is answered from here instead of writing a second row.
 * The response is stored, not the request, so a replay is byte-identical to the
 * first answer; `fingerprint` is what tells a retry from a different request that
 * reused the key.
 */
const IDEMPOTENCY_SCHEMA = `
CREATE TABLE IF NOT EXISTS idempotency_keys (
  key TEXT PRIMARY KEY,
  fingerprint TEXT NOT NULL,
  status INTEGER NOT NULL,
  body TEXT NOT NULL,
  created_at TEXT NOT NULL
);
`;

MIGRATIONS[MIGRATIONS.length] = OUTCOMES_SCHEMA;
const IDEA_VERSIONS_MIGRATION = MIGRATIONS.length - 1;

/**
 * The job state machine (#184). `key` is the idempotency key scoped to `kind`:
 * submitting the same `(kind, key)` twice returns the row that already exists
 * rather than a second job, which is what makes a retried submit safe.
 *
 * Migration 8 -> 9.
 */
const JOBS_SCHEMA = `
CREATE TABLE IF NOT EXISTS jobs (
  id TEXT PRIMARY KEY,
  kind TEXT NOT NULL,
  key TEXT NOT NULL,
  status TEXT NOT NULL,
  attempts INTEGER NOT NULL DEFAULT 0,
  checkpoint TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  error TEXT
);
-- Only an *open* job owns its key: once a job is done, failed or cancelled the
-- same key may be submitted again, which is what makes a cancel recoverable.
CREATE UNIQUE INDEX IF NOT EXISTS idx_jobs_key_open ON jobs(kind, key)
  WHERE status NOT IN ('done', 'failed', 'cancelled');
CREATE INDEX IF NOT EXISTS idx_jobs_status ON jobs(status, updated_at);
`;

MIGRATIONS[MIGRATIONS.length] = JOBS_SCHEMA;


/**
 * Suggestions (#201). The row is the durable form of `SuggestionBook`'s state
 * machine; the table stores what the core module decided, it does not decide.
 * `edit_diff` keeps the last edit as JSON so the audit event and the row agree.
 *
 * Migration 9 -> 10.
 */
const SUGGESTIONS_SCHEMA = `
CREATE TABLE IF NOT EXISTS suggestions (
  id TEXT PRIMARY KEY,
  idea_id TEXT NOT NULL,
  kind TEXT NOT NULL,
  payload TEXT NOT NULL,
  status TEXT NOT NULL,
  proposed_by TEXT NOT NULL,
  decided_by TEXT,
  decided_at TEXT,
  edit_diff TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_suggestions_idea ON suggestions(idea_id, created_at);
CREATE INDEX IF NOT EXISTS idx_suggestions_status ON suggestions(status, updated_at);
`;

/**
 * `#170`, migration 9 -> 10: appended after `#184`'s jobs migration so a database
 * already at version 9 applies this table instead of replaying jobs.
 */
MIGRATIONS[MIGRATIONS.length] = IDEMPOTENCY_SCHEMA;

/**
 * `#191`, migration 10 -> 11: the brief and spec history.
 *
 * A brief was not reversible today (`putBrief` upserts one row per idea), so a
 * recompile silently replaced what the user read. These tables keep every
 * compiled version and `getBriefByIdea` reads the latest one. The triggers make
 * "append-only" enforceable below this module: `UPDATE`, `DELETE` and a
 * replace-by-conflict (`INSERT OR REPLACE` fires no delete trigger unless
 * recursive triggers are on) all abort.
 */
const VERSION_HISTORY_SCHEMA = `
CREATE TABLE IF NOT EXISTS brief_versions (
  id TEXT PRIMARY KEY,
  idea_id TEXT NOT NULL,
  version INTEGER NOT NULL,
  body TEXT NOT NULL,
  created_at TEXT NOT NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_brief_versions_idea ON brief_versions(idea_id, version);
CREATE TRIGGER IF NOT EXISTS brief_versions_no_update
  BEFORE UPDATE ON brief_versions
  BEGIN SELECT RAISE(ABORT, 'brief_versions is append-only'); END;
CREATE TRIGGER IF NOT EXISTS brief_versions_no_delete
  BEFORE DELETE ON brief_versions
  BEGIN SELECT RAISE(ABORT, 'brief_versions is append-only'); END;
CREATE TRIGGER IF NOT EXISTS brief_versions_no_replace
  BEFORE INSERT ON brief_versions
  WHEN EXISTS (
    SELECT 1 FROM brief_versions
    WHERE id = NEW.id OR (idea_id = NEW.idea_id AND version = NEW.version)
  )
  BEGIN SELECT RAISE(ABORT, 'brief_versions is append-only'); END;
CREATE TABLE IF NOT EXISTS spec_versions (
  id TEXT PRIMARY KEY,
  idea_id TEXT NOT NULL,
  version INTEGER NOT NULL,
  body TEXT NOT NULL,
  created_at TEXT NOT NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_spec_versions_idea ON spec_versions(idea_id, version);
CREATE TRIGGER IF NOT EXISTS spec_versions_no_update
  BEFORE UPDATE ON spec_versions
  BEGIN SELECT RAISE(ABORT, 'spec_versions is append-only'); END;
CREATE TRIGGER IF NOT EXISTS spec_versions_no_delete
  BEFORE DELETE ON spec_versions
  BEGIN SELECT RAISE(ABORT, 'spec_versions is append-only'); END;
CREATE TRIGGER IF NOT EXISTS spec_versions_no_replace
  BEFORE INSERT ON spec_versions
  WHEN EXISTS (
    SELECT 1 FROM spec_versions
    WHERE id = NEW.id OR (idea_id = NEW.idea_id AND version = NEW.version)
  )
  BEGIN SELECT RAISE(ABORT, 'spec_versions is append-only'); END;
`;

MIGRATIONS[MIGRATIONS.length] = VERSION_HISTORY_SCHEMA;

/**
 * `#201`, appended last so a database already at the previous version applies
 * this table instead of replaying the migrations it already ran. A migration is
 * never inserted in the middle: `SCHEMA_VERSION` is `MIGRATIONS.length` and the
 * runner applies by position, so an insert silently skips the new DDL on every
 * database that upgraded from that version.
 */
MIGRATIONS[MIGRATIONS.length] = SUGGESTIONS_SCHEMA;

/**
 * `#203` follow-ups: a note with a due date, so "revisit this in 30 days" is a
 * row rather than a message someone has to remember. Appended last for the same
 * reason as the suggestions migration above.
 */
const FOLLOWUPS_SCHEMA = `
CREATE TABLE IF NOT EXISTS idea_followups (
  id TEXT PRIMARY KEY,
  idea_id TEXT NOT NULL,
  due_at TEXT NOT NULL,
  note TEXT NOT NULL,
  recorded_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_idea_followups_due ON idea_followups(due_at, id);
-- The same note for the same idea with the same due date is one follow-up, not
-- two reminders: recordFollowUp inserts with ON CONFLICT DO NOTHING.
CREATE UNIQUE INDEX IF NOT EXISTS idx_idea_followups_unique
  ON idea_followups(idea_id, due_at, note);
`;

MIGRATIONS[MIGRATIONS.length] = FOLLOWUPS_SCHEMA;

/**
 * `#164`: identity before permission. `principals` is who a bearer token names;
 * `api_tokens` is the verifier, never the secret. `prefix` is a non-secret
 * lookup key (the first characters of the token, as GitHub does), `salt` is
 * per-token random bytes, and `hash` is SHA-256(salt || token). `revoked_at`
 * makes revocation a fact the lookup can respect without deleting the row.
 *
 * Migration 13 -> 14 on live `main` (the card's 5 -> 6 was written against an
 * older base; a migration is appended, never inserted, because `user_version`
 * is the position in `MIGRATIONS`).
 */
const PRINCIPAL_SCHEMA = `
CREATE TABLE IF NOT EXISTS principals (
  id TEXT PRIMARY KEY,
  kind TEXT NOT NULL,
  owner_id TEXT NOT NULL,
  scopes TEXT NOT NULL,
  created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS api_tokens (
  id TEXT PRIMARY KEY,
  principal_id TEXT NOT NULL,
  prefix TEXT NOT NULL,
  salt TEXT NOT NULL,
  hash TEXT NOT NULL,
  created_at TEXT NOT NULL,
  last_used_at TEXT,
  revoked_at TEXT
);
CREATE INDEX IF NOT EXISTS idx_api_tokens_prefix ON api_tokens(prefix);
CREATE INDEX IF NOT EXISTS idx_api_tokens_principal ON api_tokens(principal_id);
`;

const PRINCIPAL_MIGRATION = MIGRATIONS.length;
MIGRATIONS[PRINCIPAL_MIGRATION] = PRINCIPAL_SCHEMA;
export const PRINCIPAL_MIGRATION_VERSION = PRINCIPAL_MIGRATION;

/**
 * The non-secret part of a token kept for indexed lookup. Twelve base64url
 * characters are 72 bits of the token: enough to make a scan rare, and not
 * enough to narrow a 256-bit secret usefully. The full token is never stored.
 */
const TOKEN_PREFIX_LENGTH = 12;

interface PrincipalRow {
  id: string;
  kind: string;
  owner_id: string;
  scopes: string;
  created_at: string;
}

/** A token joined to its principal for `listTokens`; no verifier is selected. */
interface ApiTokenListRow {
  id: string;
  principal_id: string;
  created_at: string;
  last_used_at: string | null;
  revoked_at: string | null;
  owner_id: string;
  kind: string;
}

function rowToPrincipal(row: PrincipalRow): Principal {
  assertPrincipalKind(row.kind);
  return {
    id: row.id,
    kind: row.kind as PrincipalKind,
    ownerId: row.owner_id,
    scopes: normaliseScopes(JSON.parse(row.scopes) as string[]) as Scope[],
    createdAt: row.created_at,
  };
}

/** The verifier: salted SHA-256, 64 lowercase hex characters. */
function tokenHash(salt: string, token: string): string {
  return createHash("sha256").update(salt).update(token).digest("hex");
}

/** A token row as read back; it never carries `salt` or `hash` outward. */
export interface ApiTokenRecord {
  id: string;
  principalId: string;
  prefix: string;
  createdAt: string;
  lastUsedAt: string | null;
  revokedAt: string | null;
}

/** What `putToken`/`rotateToken` tell the caller: the row id and its prefix. */
export interface ApiTokenIssued {
  id: string;
  prefix: string;
}

/**
 * One row of `listTokens`. It deliberately omits `prefix`, `salt`, `hash` and
 * the token itself: an owner can enumerate and retire credentials without the
 * listing ever holding a secret.
 */
export interface ApiTokenListEntry {
  id: string;
  principalId: string;
  ownerId: string;
  kind: PrincipalKind;
  createdAt: string;
  lastUsedAt: string | null;
  revokedAt: string | null;
}

/** A resolved bearer token: the row that matched and the principal it names. */
export interface ApiTokenMatch {
  token: ApiTokenRecord;
  principal: Principal;
}


/**
 * `#197`, migration -> +1: the per-job budget ledger. A `NULL`-free row per
 * job: the unit is one of `credits`, `tokens`, `CNY`, and `used` only ever
 * grows, so a ledger read after a crash cannot claim less was spent than the
 * caller was told. `"limit"` is quoted everywhere because it is an SQL keyword.
 */
const JOB_BUDGET_SCHEMA = `
CREATE TABLE IF NOT EXISTS job_budget (
  job_id TEXT PRIMARY KEY,
  unit TEXT NOT NULL CHECK (unit IN ('credits', 'tokens', 'CNY')),
  "limit" INTEGER NOT NULL CHECK ("limit" > 0),
  used INTEGER NOT NULL DEFAULT 0 CHECK (used >= 0),
  updated_at TEXT NOT NULL
);
`;
MIGRATIONS[MIGRATIONS.length] = JOB_BUDGET_SCHEMA;

/**
 * `#197` AC4, migration -> +1: the retry delay and the dead-letter table.
 *
 * The delay lives in `job_retry` rather than a `jobs.not_before` column on
 * purpose. `ALTER TABLE ... ADD COLUMN` is not idempotent, and the migration
 * tests build a current schema, rewind `user_version`, and reopen it — an
 * `ADD COLUMN` then fails with "duplicate column name" on a table that already
 * has it. A table created with `IF NOT EXISTS` survives that rewind, which is
 * the same reason every other migration here is a `CREATE TABLE IF NOT
 * EXISTS`.
 */
const JOB_RETRY_SCHEMA = `
CREATE TABLE IF NOT EXISTS job_retry (
  job_id TEXT PRIMARY KEY,
  not_before TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS dead_letter (
  id TEXT PRIMARY KEY,
  job_id TEXT NOT NULL,
  kind TEXT NOT NULL,
  key TEXT NOT NULL,
  reason TEXT NOT NULL,
  attempts INTEGER NOT NULL,
  created_at TEXT NOT NULL,
  replayed_job_id TEXT,
  replayed_by TEXT,
  replayed_at TEXT
);
CREATE INDEX IF NOT EXISTS idx_dead_letter_job ON dead_letter(job_id);
`;
MIGRATIONS[MIGRATIONS.length] = JOB_RETRY_SCHEMA;

/**
 * `#183` AC2: the durable half of callback replay protection. The verifier keeps
 * a per-process `Set`, which a restart or a second instance forgets; this
 * primary key is what actually refuses the second delivery. Appended like every
 * other migration -- the rewind tests rebuild a current schema, set `user_version`
 * back and reopen it, so the array index has to stay stable for each snapshot.
 */
const CALLBACK_NONCE_SCHEMA = `
CREATE TABLE IF NOT EXISTS callback_nonces (
  nonce TEXT PRIMARY KEY,
  job_id TEXT NOT NULL,
  seen_at TEXT NOT NULL
);
`;
MIGRATIONS[MIGRATIONS.length] = CALLBACK_NONCE_SCHEMA;

/**
 * Owner scoping (#165). The columns are added in code, not in this SQL: a v1
 * database need not have every table (`ideas` was introduced by the second
 * migration), and `ALTER TABLE` on a table that does not exist aborts the whole
 * migration for a file that is still a valid old Latent (#160). The SQL is a
 * comment so the ordered runner still advances `user_version` in the same
 * transaction as the work.
 */
const OWNER_SCHEMA = `
-- owner scoping is applied in #applyOwnerScoping (#165)
`;
MIGRATIONS[MIGRATIONS.length] = OWNER_SCHEMA;
const OWNER_MIGRATION = MIGRATIONS.length - 1;
/** The `user_version` of a file written just before owner scoping (#165). */
export const OWNER_MIGRATION_VERSION = OWNER_MIGRATION;

/**
 * Envelope metadata (#168): one row holds the DEK wrapped by the current KEK and
 * the key version a rotation bumps. The DEK never leaves this row unwrapped.
 */
const KEYRING_SCHEMA = `
CREATE TABLE IF NOT EXISTS keyring (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  key_version INTEGER NOT NULL,
  wrapped_dek TEXT NOT NULL,
  created_at TEXT NOT NULL
);
`;
MIGRATIONS[MIGRATIONS.length] = KEYRING_SCHEMA;

/**
 * `#710`: durable calibration pairs, one row per `Calibrator.record` call.
 * Append-only: the table has no update or delete path. The row is owner-scoped
 * at insert, so unlike the legacy tables this one never relies on the owner
 * backfill; `owner_id` is part of the shape from the first migration.
 */
const CALIBRATION_RECORDS_SCHEMA = `
CREATE TABLE IF NOT EXISTS calibration_records (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  owner_id TEXT NOT NULL,
  prediction_id TEXT NOT NULL,
  confidence REAL NOT NULL CHECK (confidence >= 0 AND confidence <= 1),
  outcome_id TEXT NOT NULL,
  success INTEGER NOT NULL CHECK (success IN (0, 1)),
  recorded_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_calibration_records_owner
  ON calibration_records(owner_id, recorded_at, id);
`;
MIGRATIONS[MIGRATIONS.length] = CALIBRATION_RECORDS_SCHEMA;

/**
 * The `PRAGMA user_version` this build writes. Exported so a test that only
 * means "the shipped version" does not have to hard-code a number that every
 * migration changes (#160).
 */
export const SCHEMA_VERSION = MIGRATIONS.length;

/** The states a job can be in (#184 AC1). */
export type JobStatus = "queued" | "running" | "paused" | "done" | "failed" | "cancelled";

/** One row of the `jobs` table. */
export interface Job {
  id: string;
  kind: string;
  key: string;
  status: JobStatus;
  attempts: number;
  checkpoint: string | null;
  created_at: string;
  updated_at: string;
  error: string | null;
  /** A re-queued job is not claimable before this instant (#197 AC4). */
  not_before: string | null;
}

interface JobRow {
  id: string;
  kind: string;
  key: string;
  status: string;
  attempts: number;
  checkpoint: string | null;
  created_at: string;
  updated_at: string;
  error: string | null;
  not_before: string | null;
}

function rowToJob(row: JobRow): Job {
  return {
    id: row.id,
    kind: row.kind,
    key: row.key,
    status: row.status as JobStatus,
    attempts: Number(row.attempts),
    checkpoint: row.checkpoint ?? null,
    created_at: row.created_at,
    updated_at: row.updated_at,
    error: row.error ?? null,
    not_before: row.not_before ?? null,
  };
}

/** One row of the `idea_followups` table (#203 AC3). */
export interface FollowUpRecord {
  id: string;
  idea_id: string;
  due_at: string;
  note: string;
  recorded_at: string;
}

/** The row is the durable form of the core `Suggestion`, so the shapes match. */
export interface SuggestionRecord {
  id: string;
  idea_id: string;
  kind: string;
  payload: Record<string, unknown>;
  status: string;
  proposed_by: string;
  decided_by: string | null;
  decided_at: string | null;
  edit_diff?: Record<string, { from: unknown; to: unknown }> | null;
  created_at: string;
  updated_at: string;
}

interface SuggestionRow {
  id: string;
  idea_id: string;
  kind: string;
  payload: string;
  status: string;
  proposed_by: string;
  decided_by: string | null;
  decided_at: string | null;
  edit_diff: string | null;
  created_at: string;
  updated_at: string;
}

function rowToSuggestion(row: SuggestionRow): SuggestionRecord {
  const record: SuggestionRecord = {
    id: row.id,
    idea_id: row.idea_id,
    kind: row.kind,
    payload: JSON.parse(row.payload) as Record<string, unknown>,
    status: row.status,
    proposed_by: row.proposed_by,
    decided_by: row.decided_by ?? null,
    decided_at: row.decided_at ?? null,
    created_at: row.created_at,
    updated_at: row.updated_at,
  };
  if (row.edit_diff) {
    record.edit_diff = JSON.parse(row.edit_diff) as Record<string, { from: unknown; to: unknown }>;
  }
  return record;
}

/** Every legal edge. A terminal state has no outgoing edge. */
export const JOB_TRANSITIONS: Readonly<Record<JobStatus, readonly JobStatus[]>> = {
  queued: ["running", "failed", "cancelled"],
  // `queued` is the retry edge (#197 AC4): a failed attempt goes back to the
  // queue with a `not_before` delay, which is what makes a retry a wait rather
  // than a spin. It is not in `paused`: a pause is for a human, a retry is for a
  // transient error.
  running: ["paused", "done", "failed", "cancelled", "queued"],
  paused: ["running", "failed", "cancelled"],
  done: [],
  failed: [],
  cancelled: [],
};

/** A job is stale after this long without a write, overridable for tests. */
export const STALE_AFTER_MS = Number(process.env.LATENT_JOB_STALE_MS ?? 10 * 60 * 1000);

/** The three currencies a job budget may be written in (#197 AC3). */
export const JOB_BUDGET_UNITS = ["credits", "tokens", "CNY"] as const;
export type JobBudgetUnit = (typeof JOB_BUDGET_UNITS)[number];

/** How many attempts a job gets before it becomes a dead letter (#197 AC4). */
export const DEFAULT_MAX_ATTEMPTS = 3;

/** The first retry delay; each attempt doubles it (#197 AC4). */
export const DEFAULT_RETRY_BASE_MS = 1000;

/** One row of `dead_letter`. `replayed_job_id` is null until a human replays it. */
export interface DeadLetter {
  id: string;
  job_id: string;
  kind: string;
  key: string;
  reason: string;
  attempts: number;
  created_at: string;
  replayed_job_id: string | null;
  replayed_by: string | null;
  replayed_at: string | null;
}

interface DeadLetterRow {
  id: string;
  job_id: string;
  kind: string;
  key: string;
  reason: string;
  attempts: number;
  created_at: string;
  replayed_job_id: string | null;
  replayed_by: string | null;
  replayed_at: string | null;
}

function rowToDeadLetter(row: DeadLetterRow): DeadLetter {
  return {
    id: String(row.id),
    job_id: String(row.job_id),
    kind: String(row.kind),
    key: String(row.key),
    reason: String(row.reason),
    attempts: Number(row.attempts),
    created_at: String(row.created_at),
    replayed_job_id: row.replayed_job_id === null ? null : String(row.replayed_job_id),
    replayed_by: row.replayed_by === null ? null : String(row.replayed_by),
    replayed_at: row.replayed_at === null ? null : String(row.replayed_at),
  };
}

/**
 * Who is asking to replay a dead letter. The same shape as
 * `packages/core/src/suggestions.ts`'s `Principal`, declared here so the store
 * does not depend on core; they collapse when `#166` lands.
 */
export interface ReplayPrincipal {
  id: string;
  kind: "human" | "model";
}

/** A refused retry, named so a caller can branch on `code`. */
export class RetryError extends Error {
  constructor(
    message: string,
    readonly code:
      | "JOB_RETRY_NOT_RUNNING"
      | "JOB_RETRY_INVALID_MAX"
      | "JOB_RETRY_INVALID_DELAY"
      | "JOB_RETRY_REASON_EMPTY",
  ) {
    super(message);
    this.name = "RetryError";
  }
}

/** A refused dead-letter operation, named so a caller can branch on `code`. */
export class DeadLetterError extends Error {
  constructor(
    message: string,
    readonly code: "JOBDLQ_FORBIDDEN" | "JOBDLQ_NOT_FOUND" | "JOBDLQ_ALREADY_REPLAYED",
  ) {
    super(message);
    this.name = "DeadLetterError";
  }
}

/** One row of `job_budget`. */
export interface JobBudget {
  job_id: string;
  unit: JobBudgetUnit;
  limit: number;
  used: number;
  updated_at: string;
}

interface JobBudgetRow {
  job_id: string;
  unit: string;
  limit: number;
  used: number;
  updated_at: string;
}

function rowToJobBudget(row: JobBudgetRow): JobBudget {
  return {
    job_id: String(row.job_id),
    unit: row.unit as JobBudgetUnit,
    limit: Number(row.limit),
    used: Number(row.used),
    updated_at: String(row.updated_at),
  };
}

/** A refused budget operation, named so a caller can branch on `code`. */
export class JobBudgetError extends Error {
  constructor(
    message: string,
    readonly code:
      | "JOB_BUDGET_INVALID_UNIT"
      | "JOB_BUDGET_INVALID_LIMIT"
      | "JOB_BUDGET_INVALID_DELTA"
      | "JOB_BUDGET_NOT_FOUND"
      | "JOB_BUDGET_NOT_RUNNING"
      | "JOB_BUDGET_EXHAUSTED"
      | "JOB_FAIL_REASON_EMPTY",
  ) {
    super(message);
    this.name = "JobBudgetError";
  }
}

/** A refused job operation, named so a caller can branch on `code`. */
export class JobError extends Error {
  constructor(
    message: string,
    readonly code:
      | "JOB_NOT_FOUND"
      | "JOB_INVALID_TRANSITION"
      | "JOB_UNKNOWN_STATUS"
      | "JOB_NOT_RUNNING"
      | "CALLBACK_NONCE_EMPTY"
      | "CALLBACK_REPLAYED",
  ) {
    super(message);
    this.name = "JobError";
  }
}

/** One outbox row, returned by `drainOutbox()`. */
export interface OutboxDelivery {
  id: string;
  event_id: string;
  type: string;
  subject: string;
  payload: unknown;
  created_at: string;
}

/**
 * The type-level half of the async refusal: a callback that returns a pending
 * value does not satisfy `Sync<T>`, so a TS caller fails `tsc` instead of
 * failing at runtime. The runtime check stays, because JS callers exist.
 */
export type Sync<T> = T extends PromiseLike<unknown> ? never : T;

function isThenable(value: unknown): boolean {
  return (
    (typeof value === "object" || typeof value === "function") &&
    value !== null &&
    typeof (value as { then?: unknown }).then === "function"
  );
}

/**
 * `#165`: an owner is an argument, not a default. A read that silently fell back
 * to one tenant would answer for every tenant, which is the defect this closes.
 */
export type OwnerScopeCode = "OWNER_REQUIRED" | "OWNER_MISMATCH";

/**
 * `#165`: the refusal a scoped call gets when it names no owner, or when a write
 * would move a row from one owner to another. The code is part of the message so
 * an operator reading stderr sees it without a class check.
 */
export class OwnerScopeError extends Error {
  readonly code: OwnerScopeCode;
  constructor(code: OwnerScopeCode, message: string) {
    super(`${code}: ${message}`);
    this.name = "OwnerScopeError";
    this.code = code;
  }
}

/** Job-queue events are infrastructure, not memory rows: they belong to the
 * one local owner a deployment has until jobs are owner-scoped themselves. */
const JOB_EVENT_OWNER = "local";

function requireOwner(ownerId: string | undefined): string {
  const owner = (ownerId ?? "").trim();
  if (owner === "") {
    throw new OwnerScopeError(
      "OWNER_REQUIRED",
      "this operation needs an owner: pass principal.ownerId",
    );
  }
  return owner;
}

function ownerMismatch(kind: string, id: string, ownerId: string): OwnerScopeError {
  return new OwnerScopeError(
    "OWNER_MISMATCH",
    `${kind} ${id} belongs to another owner; ${ownerId} cannot take it over`,
  );
}

function storeCodeError(code: string, message: string): Error & { code: string } {
  const error = new Error(message) as Error & { code: string };
  error.code = code;
  return error;
}

function uniqueViolation(error: unknown, column: string): boolean {
  const message = (error as { message?: string }).message ?? "";
  return message.includes("UNIQUE constraint failed") && message.includes(column);
}

function storeTxError(message: string): Error & { code: string } {
  const error = new Error(message) as Error & { code: string };
  error.code = "STORE_TX_ASYNC";
  return error;
}

/**
 * `#579`: a restore drill is the only proof that a backup is readable under the
 * current key and schema. The command never touches the source: it copies the
 * backup to a temporary directory, opens that copy through the real store (so
 * the KEK and the migrations are exercised, not simulated), compares the rows,
 * reads one idea back, and removes the copy in a `finally`.
 */
export type RestoreDrillCode =
  | "BACKUP_NOT_FOUND"
  | "BACKUP_INTEGRITY_FAILED"
  | "BACKUP_SCHEMA_TOO_NEW"
  | "BACKUP_RESTORE_MISMATCH"
  | "ENC_KEY_MISMATCH";

export class RestoreDrillError extends Error {
  readonly code: RestoreDrillCode;
  constructor(code: RestoreDrillCode, message: string) {
    super(`${code}: ${message}`);
    this.name = "RestoreDrillError";
    this.code = code;
  }
}

export interface RestoreDrillReport {
  db: string;
  backup: string;
  /**
   * `PRAGMA user_version` at three points: the source copy taken for the drill,
   * the backup as it was found, and the restored copy after `Store` opened it.
   * `migrated` is `true` when the backup was one or more migrations behind this
   * build and the copy was brought up by the open — the source is untouched, so
   * that is a recorded fact, not a refusal (`#623`).
   */
  schema_version: { source: number; backup: number; restored: number; migrated: boolean };
  /** Per-table row counts on both files; every entry is equal on success. */
  tables: Record<string, { source: number; restored: number }>;
  integrity: { source: "ok"; backup: "ok"; restored: "ok" };
  /** One real read through the restored store, when the backup has an idea. */
  representative: {
    idea_id: string;
    found: boolean;
    claims: number;
    events: number;
  } | null;
  temporary_removed: boolean;
}

function drillOpen(path: string, display: string = path): DatabaseSync {
  try {
    // Probes only, and read-only so the payload is never written: an rw
    // connection lets SQLite checkpoint a WAL file on close. Read-only is not
    // side-effect free, though — SQLite creates `-shm`/`-wal` next to any WAL
    // database it opens — so the probe always runs on a copy inside the drill's
    // temporary directory, never on the backup itself.
    return new DatabaseSync(path, { readOnly: true });
  } catch (error) {
    throw new RestoreDrillError(
      "BACKUP_INTEGRITY_FAILED",
      `${display} is not a readable SQLite file: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
}

function drillIntegrity(path: string, display: string = path): number {
  const db = drillOpen(path, display);
  try {
    const check = db.prepare("PRAGMA integrity_check").get() as
      | { integrity_check?: string }
      | undefined;
    if (check?.integrity_check !== "ok") {
      throw new RestoreDrillError(
        "BACKUP_INTEGRITY_FAILED",
        `${display} failed integrity_check: ${String(check?.integrity_check)}`,
      );
    }
    const version = db.prepare("PRAGMA user_version").get() as
      | { user_version?: number }
      | undefined;
    return Number(version?.user_version ?? 0);
  } catch (error) {
    if (error instanceof RestoreDrillError) throw error;
    // SQLite defers the header check until the first statement, so "not a
    // database" arrives here rather than from the constructor.
    throw new RestoreDrillError(
      "BACKUP_INTEGRITY_FAILED",
      `${path} is not a readable SQLite file: ${error instanceof Error ? error.message : String(error)}`,
    );
  } finally {
    db.close();
  }
}

function drillTableCounts(path: string, display: string = path): Record<string, number> {
  const db = drillOpen(path, display);
  try {
    const tables = db
      .prepare(
        "SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name",
      )
      .all() as Array<{ name: string }>;
    const counts: Record<string, number> = {};
    for (const { name } of tables) {
      // Table names come from the file's own schema, not from a caller; quote
      // the identifier so a name with punctuation still counts as one table.
      const quoted = `"${name.replaceAll('"', '""')}"`;
      const row = db.prepare(`SELECT COUNT(*) AS n FROM ${quoted}`).get() as
        | { n?: number }
        | undefined;
      counts[name] = Number(row?.n ?? 0);
    }
    return counts;
  } finally {
    db.close();
  }
}

export function restoreDrill(options: {
  db: string;
  backup: string;
  kek?: Buffer | null;
  /** Injected by tests so the temporary directory is observable. */
  tmpDir?: string;
}): RestoreDrillReport {
  for (const path of [options.db, options.backup]) {
    if (!existsSync(path)) {
      throw new RestoreDrillError("BACKUP_NOT_FOUND", `no such database file: ${path}`);
    }
  }

  const dir = mkdtempSync(join(options.tmpDir ?? tmpdir(), "latent-restore-"));
  let report: RestoreDrillReport | null = null;
  try {
    // Copy first, probe second — for both files. Opening a database in place,
    // even read-only, creates `-shm`/`-wal` beside it: that dirties the operator's
    // directory and, on read-only media, turns an intact file into
    // BACKUP_INTEGRITY_FAILED (#593). Each copy gets its own directory because
    // the two inputs may share a basename.
    const backupDir = join(dir, "backup");
    const sourceDir = join(dir, "source");
    mkdirSync(backupDir);
    mkdirSync(sourceDir);
    const temp = join(backupDir, basename(options.backup));
    try {
      copyFileSync(options.backup, temp);
      for (const suffix of ["-wal", "-shm"]) {
        if (existsSync(`${options.backup}${suffix}`)) {
          copyFileSync(`${options.backup}${suffix}`, `${temp}${suffix}`);
        }
      }
    } catch (error) {
      throw new RestoreDrillError(
        "BACKUP_INTEGRITY_FAILED",
        `${options.backup} could not be copied for the drill: ${error instanceof Error ? error.message : String(error)}`,
      );
    }

    const backupVersion = drillIntegrity(temp, options.backup);
    if (backupVersion > SCHEMA_VERSION) {
      throw new RestoreDrillError(
        "BACKUP_SCHEMA_TOO_NEW",
        `${options.backup} is at schema version ${String(backupVersion)} but this build supports ${String(SCHEMA_VERSION)}`,
      );
    }

    const sourceCopy = join(sourceDir, basename(options.db));
    try {
      copyFileSync(options.db, sourceCopy);
      for (const suffix of ["-wal", "-shm"]) {
        if (existsSync(`${options.db}${suffix}`)) {
          copyFileSync(`${options.db}${suffix}`, `${sourceCopy}${suffix}`);
        }
      }
    } catch (error) {
      throw new RestoreDrillError(
        "BACKUP_INTEGRITY_FAILED",
        `${options.db} could not be copied for the drill: ${error instanceof Error ? error.message : String(error)}`,
      );
    }

    const sourceVersion = drillIntegrity(sourceCopy, options.db);
    const sourceCounts = drillTableCounts(sourceCopy, options.db);

    let restored: Store;
    try {
      restored = new Store(temp, { kek: options.kek });
    } catch (error) {
      if (error instanceof StoreCryptoError) {
        throw new RestoreDrillError(
          "ENC_KEY_MISMATCH",
          `the backup did not open with this key (${error.code})`,
        );
      }
      if (error instanceof SchemaVersionError) {
        throw new RestoreDrillError(
          "BACKUP_SCHEMA_TOO_NEW",
          `the backup did not open: ${error.message}`,
        );
      }
      throw error;
    }

    try {
      const restoredCounts = drillTableCounts(temp);
      const names = [
        ...new Set([...Object.keys(sourceCounts), ...Object.keys(restoredCounts)]),
      ].sort();
      const tables: Record<string, { source: number; restored: number }> = {};
      const mismatched: string[] = [];
      for (const name of names) {
        const source = sourceCounts[name] ?? 0;
        const restoredCount = restoredCounts[name] ?? 0;
        tables[name] = { source, restored: restoredCount };
        if (source !== restoredCount) {
          mismatched.push(`${name}: ${String(source)} -> ${String(restoredCount)}`);
        }
      }
      if (mismatched.length > 0) {
        throw new RestoreDrillError(
          "BACKUP_RESTORE_MISMATCH",
          `the restored copy differs from the source (${mismatched.join(", ")})`,
        );
      }

      // Compare against the backup, never against the source: opening the copy
      // migrates it to this build, so a source-based baseline reports a pair that
      // is merely one migration behind as "changed during the drill" (`#623`).
      const restoredVersion = restored.schemaVersion();
      if (restoredVersion !== SCHEMA_VERSION) {
        throw new RestoreDrillError(
          "BACKUP_RESTORE_MISMATCH",
          `the restored copy is at schema version ${String(restoredVersion)} but this build supports ${String(SCHEMA_VERSION)}; the backup was at ${String(backupVersion)}`,
        );
      }
      const migrated = restoredVersion !== backupVersion;

      let representative: RestoreDrillReport["representative"] = null;
      const source = drillOpen(sourceCopy, options.db);
      try {
        const columns = source.prepare("PRAGMA table_info(ideas)").all() as Array<{
          name: string;
        }>;
        const ownerSelect = columns.some((column) => column.name === "owner_id")
          ? "owner_id"
          : "'local' AS owner_id";
        const row = source
          .prepare(`SELECT id, ${ownerSelect} FROM ideas ORDER BY id LIMIT 1`)
          .get() as { id: string; owner_id: string } | undefined;
        if (row !== undefined) {
          const idea = restored.getIdea(row.id, row.owner_id);
          const claims = restored.listClaims(row.id, row.owner_id);
          const events = restored.listEvents(row.owner_id, row.id);
          representative = {
            idea_id: row.id,
            found: idea !== null,
            claims: claims.length,
            events: events.length,
          };
        }
      } finally {
        source.close();
      }

      report = {
        db: options.db,
        backup: options.backup,
        schema_version: {
          source: sourceVersion,
          backup: backupVersion,
          restored: restoredVersion,
          migrated,
        },
        tables,
        integrity: { source: "ok", backup: "ok", restored: "ok" },
        representative,
        temporary_removed: false,
      };
    } finally {
      restored.close();
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
    if (report !== null) report.temporary_removed = !existsSync(dir);
  }

  if (report === null) {
    throw new RestoreDrillError("BACKUP_RESTORE_MISMATCH", "the drill produced no report");
  }
  return report;
}
