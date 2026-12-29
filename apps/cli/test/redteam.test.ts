import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { DatabaseSync } from "node:sqlite";
import { existsSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { Store } from "@latent/store";

/**
 * #576: the CLI half. The critic must propose rows without moving the idea,
 * gate or claim state, and the human `suggestions decide` command is the only
 * path that accepts one.
 */

const root = fileURLToPath(new URL("../../..", import.meta.url));
const cli = join(root, "apps/cli/src/index.ts");
const dbPath = join(tmpdir(), `latent-redteam-${process.pid}-${Date.now()}.sqlite`);

function run(args: string[], ownerId = "local") {
  return spawnSync(process.execPath, ["--import", "tsx", cli, ...args], {
    cwd: root,
    env: {
      ...process.env,
      LATENT_DB_PATH: dbPath,
      LATENT_RECONSTRUCTOR: "template",
      LATENT_OWNER_ID: ownerId,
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

function failureOf(stderr: string): { ok: boolean; error: { code: string; message: string } } {
  return JSON.parse(stderr) as { ok: boolean; error: { code: string; message: string } };
}

function cleanup(): void {
  for (const path of [dbPath, `${dbPath}-wal`, `${dbPath}-shm`]) {
    if (existsSync(path)) rmSync(path, { force: true });
  }
}

/** The rows the critic is forbidden to change, in a stable order. */
function evidenceState(): unknown {
  const db = new DatabaseSync(dbPath);
  try {
    const all = (sql: string) => db.prepare(sql).all();
    return {
      ideas: all("SELECT * FROM ideas ORDER BY id"),
      gates: all("SELECT * FROM gates ORDER BY id"),
      claims: all("SELECT * FROM claims ORDER BY id"),
    };
  } finally {
    db.close();
  }
}

/** The suggestion rows and audit events an ownership refusal must not change. */
function suggestionState(): unknown {
  const db = new DatabaseSync(dbPath);
  try {
    const all = (sql: string) => db.prepare(sql).all();
    return {
      suggestions: all("SELECT * FROM suggestions ORDER BY id"),
      events: all("SELECT * FROM events ORDER BY id"),
    };
  } finally {
    db.close();
  }
}

interface RedTeamData {
  idea_id: string;
  created: Array<{
    id: string;
    kind: string;
    status: string;
    proposed_by: string;
    payload: { stable_key: string; provenance: string };
  }>;
  skipped: string[];
  findings: Array<{
    kind: string;
    provenance: string;
    severity: string;
    title: string;
    rationale: string;
    falsifier: string;
  }>;
}

test("redteam proposes, changes no evidence state, and a second run is idempotent", () => {
  try {
    const capture = run(["capture", "a red-team seed for a heavy-metal biosensor"]);
    assert.equal(capture.status, 0, capture.stderr);
    const fragment = dataOf<{ id: string }>(capture.stdout, "capture");

    const develop = run(["develop", fragment.id, "--json"]);
    assert.equal(develop.status, 0, develop.stderr);
    const idea = dataOf<{ id: string }>(develop.stdout, "develop");

    const before = evidenceState();
    const first = run(["redteam", idea.id, "--json"]);
    assert.equal(first.status, 0, first.stderr);
    const produced = dataOf<RedTeamData>(first.stdout, "redteam");
    assert.equal(produced.idea_id, idea.id);
    assert.ok(produced.created.length > 0, "a developed idea has undecided gates to attack");
    assert.equal(produced.skipped.length, 0);
    for (const suggestion of produced.created) {
      assert.equal(suggestion.status, "proposed");
      assert.equal(suggestion.proposed_by, "producer:redteam:deterministic");
      assert.ok(["risk", "falsifier", "counterexample"].includes(suggestion.kind));
      assert.ok(suggestion.payload.provenance.trim().length > 0);
      assert.ok(suggestion.payload.stable_key.trim().length > 0);
    }
    for (const finding of produced.findings) {
      assert.ok(finding.title.length > 0);
      assert.ok(finding.rationale.length > 0);
      assert.ok(finding.falsifier.length > 0);
    }
    assert.deepEqual(evidenceState(), before, "no idea, gate, claim or assumption changed");

    const second = run(["redteam", idea.id, "--json"]);
    assert.equal(second.status, 0, second.stderr);
    const repeated = dataOf<RedTeamData>(second.stdout, "redteam");
    assert.equal(repeated.created.length, 0);
    assert.deepEqual(
      repeated.skipped.sort(),
      produced.created.map((suggestion) => suggestion.id).sort(),
    );

    const listed = run(["suggestions", idea.id, "--json"]);
    assert.equal(listed.status, 0, listed.stderr);
    const items = dataOf<{ items: Array<{ id: string; status: string }> }>(
      listed.stdout,
      "suggestions",
    ).items;
    assert.deepEqual(
      items.map((item) => item.id).sort(),
      produced.created.map((suggestion) => suggestion.id).sort(),
    );

    const firstId = produced.created[0]!.id;
    const decided = run(["suggestions", "decide", firstId, "accepted", "--json"]);
    assert.equal(decided.status, 0, decided.stderr);
    const accepted = dataOf<{ status: string; decided_by: string }>(
      decided.stdout,
      "suggestions decide",
    );
    assert.equal(accepted.status, "accepted");
    assert.equal(accepted.decided_by, "local");

    const again = run(["suggestions", "decide", firstId, "accepted", "--json"]);
    assert.equal(again.status, 1, "a decided suggestion is not decided twice");
    assert.equal(failureOf(again.stderr).error.code, "SUGGESTION_INVALID_TRANSITION");

    const afterDecision = run(["redteam", idea.id, "--json"]);
    assert.equal(afterDecision.status, 0, afterDecision.stderr);
    assert.ok(
      dataOf<RedTeamData>(afterDecision.stdout, "redteam").skipped.includes(firstId),
      "an accepted proposal is not re-proposed",
    );
  } finally {
    cleanup();
  }
});

test("redteam refuses a model it does not have and an idea that does not exist", () => {
  try {
    const capture = run(["capture", "another seed"]);
    const fragment = dataOf<{ id: string }>(capture.stdout, "capture");
    const develop = run(["develop", fragment.id, "--json"]);
    const idea = dataOf<{ id: string }>(develop.stdout, "develop");

    const model = run(["redteam", idea.id, "--model", "--json"]);
    assert.equal(model.status, 1);
    assert.equal(model.stdout, "");
    assert.equal(failureOf(model.stderr).error.code, "MODEL_UNAVAILABLE");

    const missing = run(["redteam", "idea_missing", "--json"]);
    assert.equal(missing.status, 2);
    assert.equal(missing.stdout, "");
    assert.equal(failureOf(missing.stderr).error.code, "NOT_FOUND");

    const missingDecision = run([
      "suggestions",
      "decide",
      "sug_missing",
      "accepted",
      "--json",
    ]);
    assert.equal(missingDecision.status, 2);
    assert.equal(failureOf(missingDecision.stderr).error.code, "NOT_FOUND");
  } finally {
    cleanup();
  }
});

test("suggestions decide refuses a foreign or parentless suggestion and writes nothing", () => {
  try {
    const capture = run(["capture", "a seed owned by another workspace"], "other-owner");
    assert.equal(capture.status, 0, capture.stderr);
    const fragment = dataOf<{ id: string }>(capture.stdout, "capture");

    const develop = run(["develop", fragment.id, "--json"], "other-owner");
    assert.equal(develop.status, 0, develop.stderr);
    const idea = dataOf<{ id: string }>(develop.stdout, "develop");

    const redteam = run(["redteam", idea.id, "--json"], "other-owner");
    assert.equal(redteam.status, 0, redteam.stderr);
    const foreignId = dataOf<RedTeamData>(redteam.stdout, "redteam").created[0]!.id;

    // A suggestion whose parent idea is gone, left behind in a shared database.
    const store = new Store(dbPath);
    try {
      const source = store.getSuggestion(foreignId);
      assert.ok(source);
      store.putSuggestion({ ...source, id: "sug_parentless01", idea_id: "idea_missing01" });
    } finally {
      store.close();
    }

    const before = suggestionState();
    for (const id of [foreignId, "sug_parentless01"]) {
      const refused = run(["suggestions", "decide", id, "accepted", "--json"]);
      assert.equal(refused.status, 2, "NOT_FOUND is the documented exit code");
      assert.equal(refused.stdout, "");
      assert.equal(failureOf(refused.stderr).error.code, "NOT_FOUND");
      assert.deepEqual(suggestionState(), before, "a refused decide writes no row or event");
    }

    const own = run(["suggestions", "decide", foreignId, "accepted", "--json"], "other-owner");
    assert.equal(own.status, 0, own.stderr);
    const accepted = dataOf<{ status: string; decided_by: string }>(
      own.stdout,
      "suggestions decide",
    );
    assert.equal(accepted.status, "accepted");
    assert.equal(accepted.decided_by, "other-owner");
  } finally {
    cleanup();
  }
});
