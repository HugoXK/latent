// Red-first tests for the CLI half of #283 (`latent audit purge`).
//
// Drop this file in as `apps/cli/test/audit-purge.test.ts`. Every case spawns
// the real CLI against its own SQLite file, seeds rows with hand-written `at`
// values (the store's own writer always stamps "now"), and then reads the file
// back with DatabaseSync — the same shape `cli.test.ts` already uses. Rows are
// seeded after one `audit retention --json` call so the CLI creates the schema.
import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { DatabaseSync } from "node:sqlite";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../../..", import.meta.url));
const cli = join(root, "apps/cli/src/index.ts");

interface Counts {
  events: number;
  outbox: number;
  ids: string[];
}

function isoDaysAgo(days: number): string {
  return new Date(Date.now() - days * 86_400_000).toISOString();
}

function run(
  dbPath: string,
  args: string[],
  extraEnv: Record<string, string> = {},
): { status: number | null; stdout: string; stderr: string } {
  const result = spawnSync(process.execPath, ["--import", "tsx", cli, ...args], {
    cwd: root,
    env: {
      ...process.env,
      LATENT_DB_PATH: dbPath,
      LATENT_RECONSTRUCTOR: "template",
      ...extraEnv,
    },
    encoding: "utf8",
  });
  return { status: result.status, stdout: result.stdout, stderr: result.stderr };
}

// The CLI answers one envelope per command; the purge summary is its `data`.
function summary<T>(stdout: string): T {
  const parsed = JSON.parse(stdout) as { ok: boolean; data: T };
  assert.equal(parsed.ok, true, "a successful purge answers ok:true");
  return parsed.data;
}

function withDb(body: (dbPath: string) => void): void {
  const dir = mkdtempSync(join(tmpdir(), "latent-cli-purge-"));
  const dbPath = join(dir, "latent.sqlite");
  const sidecars = [dbPath, dbPath + "-wal", dbPath + "-shm"];
  try {
    // Let the CLI create the schema; a hand-written CREATE TABLE could drift
    // from the store and would make these tests pass against a fiction.
    const created = run(dbPath, ["audit", "retention", "--json"]);
    assert.equal(created.status, 0, created.stderr);
    body(dbPath);
  } finally {
    for (const path of sidecars) {
      if (existsSync(path)) rmSync(path, { force: true });
    }
    rmSync(dir, { recursive: true, force: true });
  }
}

function seed(dbPath: string): void {
  const db = new DatabaseSync(dbPath);
  try {
    const event = db.prepare(
      "INSERT INTO events (id, at, type, subject, data) VALUES (?, ?, ?, ?, ?)",
    );
    const delivery = db.prepare(
      "INSERT INTO outbox (id, event_id, type, subject, payload, created_at, delivered_at) VALUES (?, ?, ?, ?, ?, ?, ?)",
    );
    // Two old purgeable rows, one old evidence row, one fresh row.
    event.run("evt_old_a", isoDaysAgo(400), "fragment.captured", "frg_old_a", '{"n":1}');
    event.run("evt_old_b", isoDaysAgo(120), "constraint.answered", "idea_old", '{"n":2}');
    event.run("evt_old_evidence", isoDaysAgo(400), "gate.decided", "idea_old", '{"n":3}');
    event.run("evt_fresh", isoDaysAgo(2), "fragment.captured", "frg_fresh", '{"n":4}');
    // A pending and an acked delivery row for purged events: delivered_at is
    // not consulted, so both must go with their event.
    delivery.run("ob_old_a", "evt_old_a", "fragment.captured", "frg_old_a", '{"n":1}', isoDaysAgo(400), null);
    delivery.run("ob_old_b", "evt_old_b", "constraint.answered", "idea_old", '{"n":2}', isoDaysAgo(120), isoDaysAgo(119));
    delivery.run("ob_evidence", "evt_old_evidence", "gate.decided", "idea_old", '{"n":3}', isoDaysAgo(400), null);
    delivery.run("ob_fresh", "evt_fresh", "fragment.captured", "frg_fresh", '{"n":4}', isoDaysAgo(2), null);
  } finally {
    db.close();
  }
}

function counts(dbPath: string): Counts {
  const db = new DatabaseSync(dbPath);
  try {
    const count = (table: string) =>
      (db.prepare("SELECT COUNT(*) AS n FROM " + table).get() as { n: number }).n;
    const ids = (
      db.prepare("SELECT id FROM events ORDER BY id").all() as unknown as { id: string }[]
    ).map((row) => row.id);
    return { events: count("events"), outbox: count("outbox"), ids };
  } finally {
    db.close();
  }
}

test("audit purge --dry-run reports the selection and deletes nothing", () => {
  withDb((dbPath) => {
    seed(dbPath);
    const before = counts(dbPath);
    const result = run(dbPath, ["audit", "purge", "--dry-run"]);
    assert.equal(result.status, 0, result.stderr);
    const report = summary<{
      window_days: number;
      dry_run: boolean;
      would_delete: number;
      by_type: Record<string, number>;
      retained_types: string[];
    }>(result.stdout);
    assert.equal(report.dry_run, true, "a dry run must say it was one");
    assert.equal(report.window_days, 90, "the default window is the card's 90 days");
    assert.equal(report.would_delete, 2, "only the two old purgeable rows are selected");
    assert.deepEqual(report.by_type, { "fragment.captured": 1, "constraint.answered": 1 });
    assert.ok(
      !report.retained_types.includes("gate.decided"),
      "evidence has its own category, not the on-neither-list bucket (#473)",
    );
    const after = counts(dbPath);
    assert.deepEqual(after, before, "a dry run deleted a row");
  });
});

test("audit purge without --yes or --dry-run refuses and deletes nothing", () => {
  withDb((dbPath) => {
    seed(dbPath);
    const before = counts(dbPath);
    const result = run(dbPath, ["audit", "purge"]);
    assert.notEqual(result.status, 0, "a destructive command without consent must fail");
    assert.match(
      result.stdout + result.stderr,
      /--yes/,
      "the refusal must name the flag that confirms the purge",
    );
    assert.deepEqual(counts(dbPath), before, "a refused purge deleted a row");
  });
});

test("audit purge --yes deletes the window and keeps the fresh row and the evidence", () => {
  withDb((dbPath) => {
    seed(dbPath);
    const result = run(dbPath, ["audit", "purge", "--yes"]);
    assert.equal(result.status, 0, result.stderr);
    const report = summary<{ deleted: number; include_evidence: boolean }>(
      result.stdout,
    );
    assert.equal(report.deleted, 2, "deleted counts the events, not the delivery rows");
    assert.equal(report.include_evidence, false, "the flag is echoed even when absent");
    const after = counts(dbPath);
    assert.equal(after.events, 2);
    assert.deepEqual(after.ids, ["evt_fresh", "evt_old_evidence"]);
    assert.equal(after.outbox, 2, "the purged rows' delivery rows went with them");
    assert.ok(after.ids.includes("evt_fresh"), "a fresh row was deleted");
  });
});

test("audit purge --include-evidence deletes the evidence rows and echoes the flag", () => {
  withDb((dbPath) => {
    seed(dbPath);
    const result = run(dbPath, ["audit", "purge", "--yes", "--include-evidence"]);
    assert.equal(result.status, 0, result.stderr);
    const report = summary<{ deleted: number; include_evidence: boolean }>(
      result.stdout,
    );
    assert.equal(report.deleted, 3, "the evidence row is selected only with the flag");
    assert.equal(report.include_evidence, true, "the flag must be visible in the output");
    const after = counts(dbPath);
    assert.deepEqual(after.ids, ["evt_fresh"], "evidence was deleted, the fresh row was not");
  });
});

test("audit purge reads the window from LATENT_AUDIT_RETENTION_DAYS", () => {
  withDb((dbPath) => {
    seed(dbPath);
    const result = run(dbPath, ["audit", "purge", "--yes"], {
      LATENT_AUDIT_RETENTION_DAYS: "1",
    });
    assert.equal(result.status, 0, result.stderr);
    const report = summary<{ window_days: number; deleted: number }>(result.stdout);
    assert.equal(report.window_days, 1, "the configured window, not the default");
    assert.equal(report.deleted, 3, "a one-day window also selects the two-day-old row");
    assert.ok(
      !counts(dbPath).ids.includes("evt_fresh"),
      "the two-day-old row was not selected by a one-day window",
    );
  });
});

// Mutation evidence the card asks for (run by hand, keep both halves):
// M1 in Store.listPurgeable, drop the julianday(at) < julianday(?) predicate and
//    keep the type filter only -> "audit purge --yes ..." fails on
//    "a fresh row was deleted"; restore -> green.
// M2 in the CLI, treat a bare "audit purge" as --yes -> the no-consent case
//    fails on "a destructive command without consent must fail"; restore -> green.
// M3 in the CLI, ignore --include-evidence when calling purgeAuditEvents -> the
//    evidence case fails on "the evidence row is selected only with the flag".
