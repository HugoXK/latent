import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { DatabaseSync } from "node:sqlite";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

/**
 * #187 AC5: an unknown gate id is a refusal, not a silent success, and it must
 * not write the audit event the real decision would have written.
 *
 * The behaviour is already right at this tip — `Application.decideGate` looks the
 * gate up before it applies anything — but nothing pinned it, so a refactor that
 * moved the event write above the lookup would have looked green. This is the
 * guard, not a fix.
 */

const root = fileURLToPath(new URL("../../..", import.meta.url));
const cli = join(root, "apps/cli/src/index.ts");

function withDb<T>(run: (dbPath: string) => T): T {
  const dir = mkdtempSync(join(tmpdir(), "latent-cli-gate-"));
  const dbPath = join(dir, "latent.sqlite");
  try {
    return run(dbPath);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

function run(dbPath: string, args: string[]) {
  return spawnSync(process.execPath, ["--import", "tsx", cli, ...args], {
    cwd: root,
    env: {
      ...process.env,
      LATENT_DB_PATH: dbPath,
      LATENT_RECONSTRUCTOR: "template",
    },
    encoding: "utf8",
  });
}

function dataOf<T>(stdout: string, command: string): T {
  const envelope = JSON.parse(stdout) as { ok: boolean; command: string; data: T };
  assert.equal(envelope.ok, true, `expected a success envelope: ${stdout}`);
  assert.equal(envelope.command, command);
  return envelope.data;
}

function gateDecisions(dbPath: string): number {
  const db = new DatabaseSync(dbPath);
  try {
    return (
      db.prepare("SELECT COUNT(*) AS n FROM events WHERE type = 'gate.decided'").get() as {
        n: number;
      }
    ).n;
  } finally {
    db.close();
  }
}

test("an unknown gate exits 2 with NOT_FOUND and writes no gate.decided event", () => {
  withDb((dbPath) => {
    const captured = run(dbPath, ["capture", "soil biosensor for heavy metals"]);
    assert.equal(captured.status, 0, captured.stderr);
    const fragmentId = dataOf<{ id: string }>(captured.stdout, "capture").id;

    const developed = run(dbPath, ["develop", fragmentId]);
    assert.equal(developed.status, 0, developed.stderr);
    const ideaId = dataOf<{ id: string }>(developed.stdout, "develop").id;

    assert.equal(gateDecisions(dbPath), 0, "a fresh idea has no gate decisions");

    // `--json` so the refusal is parsed rather than string-matched: the plain
    // stderr form is `NOT_FOUND: gate not found: …`, which is for a human.
    const refused = run(dbPath, ["decide", ideaId, "gate_does_not_exist", "pass", "--json"]);
    assert.equal(refused.status, 2, `expected exit 2, got ${refused.status}: ${refused.stderr}`);

    const failure = JSON.parse(refused.stderr) as {
      ok: boolean;
      error: { code: string; message: string };
    };
    assert.equal(failure.ok, false);
    assert.equal(failure.error.code, "NOT_FOUND");
    assert.match(failure.error.message, /gate_does_not_exist/);

    // The half that a "returns exit 2" test would miss: the refusal must not
    // have written the event the real decision writes.
    assert.equal(
      gateDecisions(dbPath),
      0,
      "an unknown gate must not append a gate.decided event",
    );
  });
});

test("a known gate still decides, so the refusal is about the id and not the verb", () => {
  withDb((dbPath) => {
    const captured = run(dbPath, ["capture", "soil biosensor for heavy metals"]);
    assert.equal(captured.status, 0, captured.stderr);
    const fragmentId = dataOf<{ id: string }>(captured.stdout, "capture").id;

    const developed = run(dbPath, ["develop", fragmentId]);
    assert.equal(developed.status, 0, developed.stderr);
    const ideaId = dataOf<{ id: string }>(developed.stdout, "develop").id;

    const db = new DatabaseSync(dbPath);
    const gateId = (
      db.prepare("SELECT id FROM gates WHERE idea_id = ? LIMIT 1").get(ideaId) as
        | { id: string }
        | undefined
    )?.id;
    db.close();
    assert.ok(gateId, "the developed idea has gates to decide");

    const decided = run(dbPath, ["decide", ideaId, gateId, "pass"]);
    assert.equal(decided.status, 0, decided.stderr);
    assert.equal(gateDecisions(dbPath), 1);
  });
});
