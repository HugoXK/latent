import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { DatabaseSync } from "node:sqlite";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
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

test("status answers one line for a human and a full object for --json", () => {
  withDb((dbPath) => {
    const ideaId = develop(dbPath, "soil biosensor for heavy metals");

    const human = run(dbPath, ["status", ideaId]);
    assert.equal(human.status, 0, human.stderr);
    const lines = human.stdout.trim().split("\n");
    assert.equal(lines.length, 1, `status is one line, got ${lines.length}`);
    assert.match(lines[0] ?? "", /assumption/);
    assert.match(lines[0] ?? "", /gate/);
    assert.match(lines[0] ?? "", /spent/);

    const asJson = run(dbPath, ["status", ideaId, "--json"]);
    assert.equal(asJson.status, 0, asJson.stderr);
    const body = dataOf<{
      id: string;
      status: string;
      open_assumptions: number;
      blocking_gates: number;
      blocking_questions: string[];
      spend: { cost_cny: number; calls: number };
    }>(asJson.stdout, "status");
    assert.equal(body.id, ideaId);
    assert.equal(typeof body.status, "string");
    assert.equal(typeof body.open_assumptions, "number");
    assert.equal(typeof body.blocking_gates, "number");
    assert.ok(Array.isArray(body.blocking_questions));
    // Nothing has called a model in this fixture, so the recorded spend is 0
    // rather than absent: "not spent" and "not recorded" are different answers.
    assert.equal(body.spend.cost_cny, 0);
    assert.equal(body.spend.calls, 0);
  });
});

test("status refuses an unknown id with exit 2", () => {
  withDb((dbPath) => {
    const refused = run(dbPath, ["status", "idea_does_not_exist", "--json"]);
    assert.equal(refused.status, 2, refused.stderr);
    const failure = JSON.parse(refused.stderr) as {
      ok: boolean;
      error: { code: string; message: string };
    };
    assert.equal(failure.ok, false);
    assert.equal(failure.error.code, "NOT_FOUND");
    assert.match(failure.error.message, /idea_does_not_exist/);
  });
});

test("export writes the package to stdout, a file, or refuses a bad format", () => {
  withDb((dbPath) => {
    const ideaId = develop(dbPath, "soil biosensor for heavy metals");

    // JSON is the form that can be exported before a brief exists: it carries
    // the idea, the ledger and the gates, and says why the brief is missing
    // instead of pretending the idea has none.
    const asJson = run(dbPath, ["export", ideaId, "--format", "json"]);
    assert.equal(asJson.status, 0, asJson.stderr);
    const bundle = JSON.parse(asJson.stdout) as {
      idea: { id: string };
      claims: unknown[];
      gates: unknown[];
      brief: unknown;
      brief_error: string | null;
    };
    assert.equal(bundle.idea.id, ideaId);
    assert.ok(Array.isArray(bundle.claims));
    assert.ok(Array.isArray(bundle.gates));
    assert.equal(bundle.brief, null);
    assert.match(bundle.brief_error ?? "", /BLOCKING_CONSTRAINTS/);

    const target = join(dirname(dbPath), "bundle.json");
    const toFile = run(dbPath, ["export", ideaId, "--format", "json", "-o", target]);
    assert.equal(toFile.status, 0, toFile.stderr);
    assert.equal(toFile.stdout.trim(), "", "a file export writes nothing to stdout");
    assert.equal(JSON.parse(readFileSync(target, "utf8")).idea.id, ideaId);

    const dash = run(dbPath, ["export", ideaId, "--format", "json", "-o", "-"]);
    assert.equal(dash.status, 0, dash.stderr);
    assert.match(dash.stdout, /"idea"/);

    // A document that does not exist yet is a refusal with a next step, not an
    // empty file: `md` has nothing to render without a brief.
    const noBrief = run(dbPath, ["export", ideaId, "--format", "md"]);
    assert.equal(noBrief.status, 2, noBrief.stderr);
    assert.match(noBrief.stderr, /NO_BRIEF|brief/);
    assert.match(noBrief.stderr, /latent brief/);

    const bad = run(dbPath, ["export", ideaId, "--format", "pdf"]);
    assert.equal(bad.status, 1, bad.stderr);
    assert.match(bad.stderr, /md, json, html/);
  });
});

test("export refuses an unknown idea with exit 2", () => {
  withDb((dbPath) => {
    const refused = run(dbPath, ["export", "idea_does_not_exist", "--format", "md"]);
    assert.equal(refused.status, 2, refused.stderr);
    assert.match(refused.stderr, /idea_does_not_exist/);
  });
});

test("verify counts the ledger without compiling a brief", () => {
  withDb((dbPath) => {
    const ideaId = develop(dbPath, "soil biosensor for heavy metals");

    const verified = run(dbPath, ["verify", ideaId, "--json"]);
    assert.equal(verified.status, 0, verified.stderr);
    const body = dataOf<{
      idea_id: string;
      total: number;
      counts: Record<string, number>;
      brief: unknown;
    }>(verified.stdout, "verify");
    assert.equal(body.idea_id, ideaId);
    assert.equal(
      Object.values(body.counts).reduce((sum, n) => sum + n, 0),
      body.total,
    );
    // AC3 is independent of `brief`: asking for the verdict must not write one.
    const shown = run(dbPath, ["show", ideaId, "--json"]);
    assert.equal(shown.status, 0, shown.stderr);
    assert.equal(dataOf<{ brief: unknown }>(shown.stdout, "show").brief, null);
  });
});

test("verify exits 3 when the ledger holds an unsupported claim", () => {
  withDb((dbPath) => {
    const ideaId = develop(dbPath, "soil biosensor for heavy metals");
    // A verified claim with no source is exactly what the verifier demotes.
    // Writing it directly models a legacy row rather than inventing a CLI path.
    const db = new DatabaseSync(dbPath);
    try {
      const row = db
        .prepare("SELECT id, data FROM claims WHERE idea_id = ? ORDER BY id LIMIT 1")
        .get(ideaId) as { id: string; data: string } | undefined;
      assert.ok(row, "develop wrote a claim");
      const claim = JSON.parse(row.data) as Record<string, unknown>;
      claim.status = "verified";
      claim.confidence_basis = "B";
      claim.sources = [];
      db.prepare("UPDATE claims SET status = ?, data = ? WHERE id = ?").run(
        "verified",
        JSON.stringify(claim),
        row.id,
      );
    } finally {
      db.close();
    }

    const refused = run(dbPath, ["verify", ideaId, "--json"]);
    assert.equal(refused.status, 3, refused.stderr);
    const body = dataOf<{ counts: { unsupported: number } }>(
      refused.stdout,
      "verify",
    );
    assert.equal(body.counts.unsupported, 1);
  });
});

test("verify refuses an unknown idea with exit 2", () => {
  withDb((dbPath) => {
    const refused = run(dbPath, ["verify", "idea_does_not_exist", "--json"]);
    assert.equal(refused.status, 2, refused.stderr);
    assert.match(refused.stderr, /idea_does_not_exist/);
  });
});

function failureOf(stderr: string): { error: { code: string; message: string } } {
  return JSON.parse(stderr) as { error: { code: string; message: string } };
}

test("park and kill ask before changing the idea, and --yes is the answer", () => {
  withDb((dbPath) => {
    const ideaId = develop(dbPath, "soil biosensor for heavy metals");

    // A pipe is not a TTY: there is nobody to ask, so the command refuses
    // instead of writing the change unconfirmed.
    const refused = run(dbPath, ["park", ideaId, "--reason", "waiting", "--json"]);
    assert.equal(refused.status, 1, refused.stderr);
    assert.equal(failureOf(refused.stderr).error.code, "NEEDS_TTY");
    assert.match(failureOf(refused.stderr).error.message, /--yes/);

    const unchanged = run(dbPath, ["status", ideaId, "--json"]);
    assert.equal(dataOf<{ status: string }>(unchanged.stdout, "status").status, "developed");

    const parked = run(dbPath, ["park", ideaId, "--reason", "waiting", "--yes", "--json"]);
    assert.equal(parked.status, 0, parked.stderr);
    assert.equal(dataOf<{ status: string }>(parked.stdout, "park").status, "parked");
  });
});

test("incubate is wired to the runtime and says when none is configured", () => {
  withDb((dbPath) => {
    const ideaId = develop(dbPath, "soil biosensor for heavy metals");
    const refused = run(dbPath, ["incubate", ideaId, "--yes", "--json"]);
    assert.equal(refused.status, 1, refused.stderr);
    assert.match(failureOf(refused.stderr).error.message, /runtime/i);
  });
});
