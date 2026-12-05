import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

/**
 * #187 AC1: the loop cannot be run by someone who has to remember ids.
 * `latent list [fragments|ideas] [--limit N] [--json]` is the way back in.
 */

const root = fileURLToPath(new URL("../../..", import.meta.url));
const cli = join(root, "apps/cli/src/index.ts");

function withDb<T>(run: (dbPath: string) => T): T {
  const dir = mkdtempSync(join(tmpdir(), "latent-cli-list-"));
  try {
    return run(join(dir, "latent.sqlite"));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

function run(dbPath: string, args: string[]) {
  return spawnSync(process.execPath, ["--import", "tsx", cli, ...args], {
    cwd: root,
    env: { ...process.env, LATENT_DB_PATH: dbPath, LATENT_RECONSTRUCTOR: "template" },
    encoding: "utf8",
  });
}

function dataOf<T>(stdout: string, command: string): T {
  const envelope = JSON.parse(stdout) as { ok: boolean; command: string; data: T };
  assert.equal(envelope.ok, true, `expected a success envelope: ${stdout}`);
  assert.equal(envelope.command, command);
  return envelope.data;
}

function develop(dbPath: string, content: string): string {
  const captured = run(dbPath, ["capture", content]);
  assert.equal(captured.status, 0, captured.stderr);
  const fragmentId = dataOf<{ id: string }>(captured.stdout, "capture").id;
  const developed = run(dbPath, ["develop", fragmentId]);
  assert.equal(developed.status, 0, developed.stderr);
  return dataOf<{ id: string }>(developed.stdout, "develop").id;
}

test("an empty database says so and exits 0", () => {
  withDb((dbPath) => {
    const listed = run(dbPath, ["list"]);
    assert.equal(listed.status, 0, listed.stderr);
    assert.match(listed.stdout, /no ideas/);
  });
});

test("list shows recent ideas, newest first", () => {
  withDb((dbPath) => {
    const first = develop(dbPath, "soil biosensor for heavy metals");
    const second = develop(dbPath, "paper-based arsenic test strip");

    const listed = run(dbPath, ["list", "ideas", "--json"]);
    assert.equal(listed.status, 0, listed.stderr);
    const { items } = dataOf<{ items: Array<{ id: string; created_at?: string }> }>(
      listed.stdout,
      "list ideas",
    );
    assert.deepEqual(
      items.map((item) => item.id),
      [second, first],
      "newest idea first",
    );
  });
});

test("--limit caps the list and is validated", () => {
  withDb((dbPath) => {
    develop(dbPath, "soil biosensor for heavy metals");
    develop(dbPath, "paper-based arsenic test strip");

    const limited = run(dbPath, ["list", "ideas", "--limit", "1", "--json"]);
    assert.equal(limited.status, 0, limited.stderr);
    assert.equal(dataOf<{ items: unknown[] }>(limited.stdout, "list ideas").items.length, 1);

    for (const bad of ["0", "201", "-1", "abc"]) {
      const refused = run(dbPath, ["list", "ideas", "--limit", bad]);
      assert.equal(refused.status, 1, `--limit ${bad} must be refused`);
      assert.match(refused.stderr, /limit/);
    }
  });
});

test("list fragments is the other half of not memorising ids", () => {
  withDb((dbPath) => {
    const captured = run(dbPath, ["capture", "soil biosensor for heavy metals"]);
    assert.equal(captured.status, 0, captured.stderr);
    const fragmentId = dataOf<{ id: string }>(captured.stdout, "capture").id;

    const listed = run(dbPath, ["list", "fragments", "--json"]);
    assert.equal(listed.status, 0, listed.stderr);
    const { items } = dataOf<{ items: Array<{ id: string }> }>(listed.stdout, "list fragments");
    assert.deepEqual(
      items.map((item) => item.id),
      [fragmentId],
    );
  });
});

test("the human form prints one line per item and no ids-only wall", () => {
  withDb((dbPath) => {
    develop(dbPath, "soil biosensor for heavy metals");
    const listed = run(dbPath, ["list", "ideas"]);
    assert.equal(listed.status, 0, listed.stderr);
    assert.match(listed.stdout, /idea_/);
    assert.match(listed.stdout, /proposed|developed|incubating/);
  });
});
