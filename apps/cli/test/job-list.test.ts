import test, { after } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { Store } from "../../../packages/store/src/index.js";
import type { Job } from "../../../packages/store/src/index.js";

/**
 * `#769`: the local read surface over the queue. The command is local-only:
 * it opens the store's jobs table, never the HTTP view, and keeps the server's
 * six-state machine and newest-first ordering.
 */

const root = fileURLToPath(new URL("../../..", import.meta.url));
const cli = join(root, "apps/cli/src/index.ts");
const dir = mkdtempSync(join(tmpdir(), "latent-job-list-"));
after(() => rmSync(dir, { recursive: true, force: true }));

const STATUSES = [
  "queued",
  "running",
  "paused",
  "done",
  "failed",
  "cancelled",
] as const;

let sequence = 0;
function dbPath(): string {
  sequence += 1;
  return join(dir, `jobs-${sequence}.sqlite`);
}

function at(minute: number): Date {
  return new Date(Date.UTC(2026, 11, 1, 0, minute));
}

interface Ran {
  status: number | null;
  stdout: string;
  stderr: string;
}

function run(db: string, args: string[]): Ran {
  const result = spawnSync(process.execPath, ["--import", "tsx", cli, ...args], {
    cwd: root,
    env: {
      ...process.env,
      LATENT_DB_PATH: db,
      LATENT_RECONSTRUCTOR: "template",
    },
    encoding: "utf8",
  });
  return { status: result.status, stdout: result.stdout, stderr: result.stderr };
}

function seed<T>(db: string, fill: (store: Store) => T): T {
  const store = new Store(db);
  try {
    return fill(store);
  } finally {
    store.close();
  }
}

function row(job: Job): string {
  const base = [
    job.id,
    job.kind,
    job.status,
    job.key,
    String(job.attempts),
    job.updated_at,
  ].join("  ");
  return job.error === null
    ? base
    : `${base}  error=${job.error.split(/\r?\n/, 1)[0]}`;
}

function success(ran: Ran): { items: Job[] } {
  assert.equal(ran.status, 0, ran.stderr);
  const envelope = JSON.parse(ran.stdout) as {
    ok: boolean;
    command: string;
    data: { items: Job[] };
  };
  assert.equal(envelope.ok, true);
  assert.equal(envelope.command, "job list");
  return envelope.data;
}

function failure(ran: Ran): { code: string; message: string } {
  assert.equal(ran.status, 1, `expected exit 1: ${ran.stderr}`);
  assert.equal(ran.stdout, "", "a refusal writes nothing to stdout");
  const envelope = JSON.parse(ran.stderr) as {
    ok: boolean;
    command: string;
    error: { code: string; message: string };
  };
  assert.equal(envelope.ok, false);
  assert.equal(envelope.command, "job list");
  return envelope.error;
}

test("an empty store prints no jobs, and help lists the command", () => {
  const db = dbPath();

  const empty = run(db, ["job", "list"]);
  assert.equal(empty.status, 0, empty.stderr);
  assert.equal(empty.stdout.trim(), "no jobs");

  const help = run(db, ["help"]);
  assert.equal(help.status, 0, help.stderr);
  assert.match(help.stdout, /^\s+latent job list \[--status <status>\] \[--limit N\]/m);
});

test("lists every status newest-first, prints the first error line, and filters", () => {
  const db = dbPath();
  const jobs = seed(db, (store) => {
    const claimed = store.submitJob({
      kind: "incubate",
      key: "idea_running",
      at: at(0),
    });
    const running = store.claimNextJob(at(1));
    assert.equal(running?.id, claimed.id, "the first queued job is the one claimed");
    assert.equal(running?.attempts, 1);

    const queued = store.submitJob({
      kind: "incubate",
      key: "idea_queued",
      at: at(0),
    });

    const doneStart = store.submitJob({
      kind: "incubate",
      key: "idea_done",
      at: at(0),
    });
    store.transitionJob(doneStart.id, "running", at(1));
    const done = store.transitionJob(doneStart.id, "done", at(2));

    const failedStart = store.submitJob({
      kind: "incubate",
      key: "idea_failed",
      at: at(0),
    });
    store.transitionJob(failedStart.id, "running", at(1));
    const failed = store.transitionJob(
      failedStart.id,
      "failed",
      at(3),
      "model timeout\nsecond line",
    );

    const pausedStart = store.submitJob({
      kind: "incubate",
      key: "idea_paused",
      at: at(0),
    });
    store.transitionJob(pausedStart.id, "running", at(1));
    const paused = store.transitionJob(pausedStart.id, "paused", at(4));

    const cancelledStart = store.submitJob({
      kind: "incubate",
      key: "idea_cancelled",
      at: at(0),
    });
    const cancelled = store.transitionJob(cancelledStart.id, "cancelled", at(5));

    return [cancelled, paused, failed, done, running, queued] as Job[];
  });

  const listed = run(db, ["job", "list"]);
  assert.equal(listed.status, 0, listed.stderr);
  assert.deepEqual(
    listed.stdout.trimEnd().split("\n"),
    jobs.map(row),
    "the human form is newest-first and names every field",
  );

  const filtered = run(db, ["job", "list", "--status", "failed"]);
  assert.equal(filtered.status, 0, filtered.stderr);
  assert.equal(filtered.stdout.trimEnd(), row(jobs[2]!));
  assert.doesNotMatch(filtered.stdout, /second line/);
});

test("--limit cuts the page and defaults to 20", () => {
  const db = dbPath();
  const jobs = seed(db, (store) => {
    const created: Job[] = [];
    for (let index = 0; index < 21; index += 1) {
      created.push(
        store.submitJob({
          kind: "incubate",
          key: `idea_${String(index).padStart(2, "0")}`,
          at: at(index),
        }),
      );
    }
    return created;
  });

  const defaults = run(db, ["job", "list"]);
  assert.equal(defaults.status, 0, defaults.stderr);
  const defaultLines = defaults.stdout.trimEnd().split("\n");
  assert.equal(defaultLines.length, 20);
  assert.equal(defaultLines[0], row(jobs[20]!));
  assert.equal(defaultLines[19], row(jobs[1]!), "the oldest row is the one dropped");

  const limited = run(db, ["job", "list", "--limit", "3"]);
  assert.equal(limited.status, 0, limited.stderr);
  assert.deepEqual(
    limited.stdout.trimEnd().split("\n"),
    [jobs[20]!, jobs[19]!, jobs[18]!].map(row),
  );
});

test("--json emits the normal envelope with the complete Job rows", () => {
  const db = dbPath();
  const failed = seed(db, (store) => {
    const queued = store.submitJob({
      kind: "incubate",
      key: "idea_json",
      checkpoint: "segment_1",
      at: at(0),
    });
    store.transitionJob(queued.id, "running", at(1));
    return store.transitionJob(queued.id, "failed", at(2), "boom\nmore");
  });

  const body = success(run(db, ["job", "list", "--json"]));
  assert.equal(body.items.length, 1);
  assert.deepEqual(body.items[0], failed);
  assert.equal(body.items[0]?.checkpoint, "segment_1");
  assert.equal(body.items[0]?.not_before, null);
});

test("a bad limit is USAGE and a bad status is INVALID_STATUS naming all six", () => {
  const db = dbPath();

  for (const limit of ["0", "201", "abc"]) {
    const error = failure(run(db, ["job", "list", "--limit", limit, "--json"]));
    assert.equal(error.code, "USAGE");
    assert.match(error.message, /--limit must be a whole number from 1 to 200/);
  }

  const error = failure(
    run(db, ["job", "list", "--status", "bogus", "--json"]),
  );
  assert.equal(error.code, "INVALID_STATUS");
  for (const status of STATUSES) {
    assert.ok(error.message.includes(status), `the refusal names ${status}`);
  }
});
