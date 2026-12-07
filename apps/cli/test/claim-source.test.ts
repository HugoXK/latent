import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { DatabaseSync } from "node:sqlite";
import { rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../../..", import.meta.url));
const cli = join(root, "apps/cli/src/index.ts");
const dbPath = join(
  tmpdir(),
  `latent-claim-source-${process.pid}-${Date.now()}.sqlite`,
);

function run(args: string[]) {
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
  const envelope = JSON.parse(stdout) as {
    ok: boolean;
    command: string;
    data: T;
  };
  assert.equal(envelope.ok, true, stdout);
  assert.equal(envelope.command, command);
  return envelope.data;
}

/** The template reconstructor emits a grade-C claim; the schema forbids verifying it. */
function gradeB(ideaId: string): { id: string; text: string } {
  const db = new DatabaseSync(dbPath);
  try {
    const row = db
      .prepare("SELECT id, data FROM claims WHERE idea_id = ? ORDER BY id LIMIT 1")
      .get(ideaId) as { id: string; data: string } | undefined;
    assert.ok(row, "the develop step must have written a claim");
    const claim = JSON.parse(row.data) as Record<string, unknown>;
    claim.confidence_basis = "B";
    db.prepare("UPDATE claims SET data = ? WHERE id = ?").run(
      JSON.stringify(claim),
      row.id,
    );
    return { id: row.id, text: String(claim.text) };
  } finally {
    db.close();
  }
}

test("the CLI attaches a source, promotes the claim and re-verifies it", () => {
  try {
    const captured = run(["capture", "soil biosensor for arsenic", "--json"]);
    assert.equal(captured.status, 0, captured.stderr);
    const fragment = dataOf<{ id: string }>(captured.stdout, "capture");

    const developed = run(["develop", fragment.id, "--json"]);
    assert.equal(developed.status, 0, developed.stderr);
    const idea = dataOf<{ id: string }>(developed.stdout, "develop");

    const exported = run([
      "ledger",
      "export",
      idea.id,
      "--format",
      "jsonl",
    ]);
    assert.equal(exported.status, 0, exported.stderr);
    assert.ok(exported.stdout.trim() !== "");
    const claim = gradeB(idea.id);

    const attached = run([
      "claim",
      "add-source",
      idea.id,
      claim.id,
      "--kind",
      "web",
      "--url",
      "https://example.org/readout",
      "--span",
      claim.text,
      "--json",
    ]);
    assert.equal(attached.status, 0, attached.stderr);
    const result = dataOf<{
      claim: { status: string; sources: unknown[] };
      promotion: { outcome: string };
    }>(attached.stdout, "claim add-source");
    assert.equal(result.promotion.outcome, "verified");
    assert.equal(result.claim.status, "verified");
    assert.equal(result.claim.sources.length, 1);

    const verified = run(["claim", "verify", idea.id, claim.id, "--json"]);
    assert.equal(verified.status, 0, verified.stderr);
    const again = dataOf<{ claim: { status: string } }>(
      verified.stdout,
      "claim verify",
    );
    assert.equal(again.claim.status, "verified");
  } finally {
    rmSync(dbPath, { force: true });
  }
});

test("an invalid source kind is a usage refusal with a stable code", () => {
  try {
    const captured = run(["capture", "a fragment", "--json"]);
    assert.equal(captured.status, 0, captured.stderr);
    const fragment = dataOf<{ id: string }>(captured.stdout, "capture");
    const developed = run(["develop", fragment.id, "--json"]);
    assert.equal(developed.status, 0, developed.stderr);
    const idea = dataOf<{ id: string }>(developed.stdout, "develop");
    const claim = gradeB(idea.id);

    const refused = run([
      "claim",
      "add-source",
      idea.id,
      claim.id,
      "--kind",
      "blog",
      "--url",
      "https://example.org/x",
      "--span",
      claim.text,
      "--json",
    ]);
    assert.equal(refused.status, 1);
    assert.match(refused.stderr, /INVALID_SOURCE_KIND/);
  } finally {
    rmSync(dbPath, { force: true });
  }
});
