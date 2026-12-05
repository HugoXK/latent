import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { DatabaseSync } from "node:sqlite";

/**
 * #191 AC3: `latent brief undo` appends a stored version instead of deleting the
 * ones after it. The red half: the subcommand is not parsed at the unbroken tip, so
 * `brief undo <idea-id>` compiles a second brief and prints Markdown.
 */

const root = fileURLToPath(new URL("../../..", import.meta.url));
const cli = join(root, "apps/cli/src/index.ts");
const dbPath = join(tmpdir(), `latent-brief-undo-${process.pid}-${Date.now()}.sqlite`);

function run(args: string[]) {
  return spawnSync(process.execPath, ["--import", "tsx", cli, ...args], {
    cwd: root,
    env: { ...process.env, LATENT_DB_PATH: dbPath },
    encoding: "utf8",
  });
}

function data<T>(stdout: string): T {
  return (JSON.parse(stdout) as { data: T }).data;
}

function cleanup(): void {
  for (const path of [dbPath, `${dbPath}-wal`, `${dbPath}-shm`]) {
    if (existsSync(path)) rmSync(path, { force: true });
  }
}

/** A compiled idea, reached the documented way so the fixture is not a hand-built brief. */
function compiledIdea(): { id: string; brief: Record<string, unknown> } {
  const captured = run(["capture", "A collar that logs heat stress in the barn", "--json"]);
  assert.equal(captured.status, 0, captured.stderr);
  const fragment = data<{ id: string }>(captured.stdout);
  const developed = run(["develop", fragment.id, "--json"]);
  assert.equal(developed.status, 0, developed.stderr);
  const idea = data<{ id: string }>(developed.stdout);
  // The gate variables are blocking: a brief refuses to compile (exit 3) until
  // every one is answered, which is the documented path and not test scaffolding.
  const asked = run(["ask", idea.id, "--json"]);
  assert.equal(asked.status, 0, asked.stderr);
  const question = data<{ question: { variable: string; blocking?: boolean } | null }>(
    asked.stdout,
  ).question;
  assert.equal(question?.blocking, true);
  for (const [variable, value] of [
    ["lab.bsl", "1"],
    ["lab.readers", "plate_reader"],
    ["time.summer_weeks", "6"],
    ["success.metric", "detection_limit"],
  ] as const) {
    const answer = run(["answer", idea.id, variable, value]);
    assert.equal(answer.status, 0, answer.stderr);
  }
  const confirmed = run(["confirm", idea.id, "--all"]);
  assert.equal(confirmed.status, 0, confirmed.stderr);
  const decided = run(["decide", idea.id, "--all", "pass", "--reason", "test"]);
  assert.equal(decided.status, 0, decided.stderr);
  const compiled = run(["brief", idea.id, "--json"]);
  assert.equal(compiled.status, 0, compiled.stderr);
  return { id: idea.id, brief: data<Record<string, unknown>>(compiled.stdout) };
}

test("undo appends the previous version and keeps the history", () => {
  try {
    const { id: ideaId, brief: first } = compiledIdea();

    // The fixture already compiled version 1; a second compile is version 2, so
    // undo with no `--to` goes back to version 1.
    assert.equal(run(["brief", ideaId, "--format", "json"]).status, 0);
    const undone = run(["brief", "undo", ideaId, "--json"]);
    assert.equal(undone.status, 0, undone.stderr);
    const result = data<{ from: number; to: number; version: number }>(undone.stdout);
    assert.deepEqual(result, { from: 2, to: 1, version: 3 });

    // The append is only an undo if a reader sees the restored document: the
    // v2 compile is newer, but v3 (the undo) is the current version.
    const shown = run(["show", ideaId, "--json"]);
    assert.equal(shown.status, 0, shown.stderr);
    assert.deepEqual(
      data<{ brief: Record<string, unknown> }>(shown.stdout).brief,
      first,
      "latent show returns the v1 body after the undo",
    );

    const db = new DatabaseSync(dbPath);
    try {
      const rows = db
        .prepare("SELECT version FROM brief_versions WHERE idea_id = ? ORDER BY version")
        .all(ideaId) as { version: number }[];
      assert.deepEqual(
        rows.map((row) => row.version),
        [1, 2, 3],
        "an undo must append, never delete",
      );
      const events = db
        .prepare("SELECT data FROM events WHERE type = 'brief.undone'")
        .all() as { data: string }[];
      assert.equal(events.length, 1);
      assert.deepEqual(JSON.parse(events[0]!.data), { from: 2, to: 1 });
      const current = db
        .prepare("SELECT body FROM brief_versions WHERE idea_id = ? AND version = 3")
        .get(ideaId) as { body: string };
      assert.equal(
        (JSON.parse(current.body) as { one_liner: string }).one_liner,
        first.one_liner,
        "the new current version carries the target body",
      );
    } finally {
      db.close();
    }
  } finally {
    cleanup();
  }
});

test("--to picks an earlier version, refuses the current one, and names an unknown one", () => {
  try {
    const { id: ideaId } = compiledIdea();
    assert.equal(run(["brief", ideaId, "--format", "json"]).status, 0);

    // The current version is 2; `--to 2` is refused rather than appending a
    // byte-identical v3. `ApplicationValidationError` maps to `USAGE` in the CLI,
    // so the named code is pinned at the application layer and the message here.
    const current = run(["brief", "undo", ideaId, "--to", "2", "--json"]);
    assert.equal(current.status, 1, current.stderr);
    assert.equal(current.stdout, "");
    assert.match(current.stderr, /version 2 is already current/);

    const named = run(["brief", "undo", ideaId, "--to", "1", "--json"]);
    assert.equal(named.status, 0, named.stderr);
    assert.deepEqual(data<{ from: number; to: number }>(named.stdout), { from: 2, to: 1, version: 3 });

    const refused = run(["brief", "undo", ideaId, "--to", "9", "--json"]);
    assert.equal(refused.status, 1, refused.stderr);
    assert.equal(refused.stdout, "");
    // `ApplicationValidationError` maps to the `USAGE` code (#1719), so the
    // version that does not exist is named in the message, not in the code.
    assert.match(refused.stderr, /version 9 does not exist/);
  } finally {
    cleanup();
  }
});

test("the subcommand form is required, so a bare undo does not compile", () => {
  try {
    const { id: ideaId } = compiledIdea();
    const missing = run(["brief", "undo"]);
    assert.equal(missing.status, 1, missing.stderr);
    assert.match(missing.stderr, /brief undo <idea-id>/);
    assert.equal(run(["brief", "undo", ideaId, "--to", "0"]).status, 1);
    assert.equal(run(["brief", "undo", ideaId, "--to", "v1"]).status, 1);
  } finally {
    cleanup();
  }
});
