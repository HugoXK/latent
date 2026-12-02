import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { DatabaseSync } from "node:sqlite";
import { existsSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../../..", import.meta.url));
const cli = join(root, "apps/cli/src/index.ts");
const dbPath = join(tmpdir(), `latent-cli-${process.pid}-${Date.now()}.sqlite`);

function rowCounts(): {
  ideas: number;
  claims: number;
  gates: number;
  events: number;
  outbox: number;
} {
  const db = new DatabaseSync(dbPath);
  try {
    const count = (table: string) =>
      (
        db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get() as {
          n: number;
        }
      ).n;
    return {
      ideas: count("ideas"),
      claims: count("claims"),
      gates: count("gates"),
      events: count("events"),
      outbox: count("outbox"),
    };
  } finally {
    db.close();
  }
}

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

const modelEnv = {
  LATENT_RECONSTRUCTOR: "model",
  LATENT_MODEL_BASE_URL: "https://example.test/v1",
  LATENT_MODEL_API_KEY: "test-key",
  LATENT_MODEL_NAME: "test-model",
};

/** Run the CLI with the given environment merged over the defaults. */
function runEnv(extra: Record<string, string>, args: string[]) {
  return spawnSync(process.execPath, ["--import", "tsx", cli, ...args], {
    cwd: root,
    env: { ...process.env, LATENT_DB_PATH: dbPath, ...extra },
    encoding: "utf8",
  });
}

function cleanup(): void {
  for (const path of [dbPath, `${dbPath}-wal`, `${dbPath}-shm`]) {
    if (existsSync(path)) rmSync(path, { force: true });
  }
}

// Commands whose `--format json` / `--json` form the envelope test below pins,
// recorded where the assertion is made. The new `#280` test compares this list
// with the rows of the `--json` table in docs/api.md, so a deleted or renamed
// row fails CI instead of only the prose going stale.
const pinnedEnvelopeCommands: string[] = [];

function pinEnvelope(command: string): void {
  pinnedEnvelopeCommands.push(command);
}

test("eval validate accepts a valid replay case and reports a leak", () => {
  try {
    const valid = run([
      "eval",
      "validate",
      "data/replay/fixtures/valid/igem-illustrative-001.json",
    ]);
    assert.equal(valid.status, 0, valid.stderr);
    const parsed = JSON.parse(valid.stdout) as {
      ok: boolean;
      id: string;
      illustrative: boolean;
    };
    assert.equal(parsed.ok, true);
    assert.equal(parsed.id, "replay_igem-illustrative-001");
    assert.equal(parsed.illustrative, true);

    const invalid = run([
      "eval",
      "validate",
      "data/replay/fixtures/invalid/leak-seed.json",
    ]);
    assert.equal(invalid.status, 1, invalid.stderr);
    const result = JSON.parse(invalid.stdout) as {
      ok: boolean;
      issues: Array<{ code: string }>;
    };
    assert.equal(result.ok, false);
    assert.ok(result.issues.some((issue) => issue.code === "SEED_LEAK"));
  } finally {
    cleanup();
  }
});

test("eval replay runs the harness on a valid case", () => {
  try {
    const result = run([
      "eval",
      "replay",
      "data/replay/fixtures/valid/igem-illustrative-001.json",
    ]);
    assert.equal(result.status, 0, result.stderr);
    const parsed = JSON.parse(result.stdout) as {
      case_id: string;
      candidate: { seed_found: boolean };
      passed: boolean;
    };
    assert.equal(parsed.case_id, "replay_igem-illustrative-001");
    assert.equal(typeof parsed.candidate.seed_found, "boolean");
  } finally {
    cleanup();
  }
});

test("capture -> develop -> confirm -> decide -> brief", () => {
  try {
    const capture = run(["capture", "soil biosensor for heavy metals"]);
    assert.equal(capture.status, 0, capture.stderr);
    const fragment = JSON.parse(capture.stdout) as { id: string };

    const develop = run(["develop", fragment.id]);
    assert.equal(develop.status, 0, develop.stderr);
    const idea = JSON.parse(develop.stdout) as { id: string };

    const ledger = run(["ledger", "export", idea.id]);
    assert.equal(ledger.status, 0, ledger.stderr);
    const firstClaim = JSON.parse(
      ledger.stdout.trim().split("\n")[0] ?? "{}",
    ) as { id?: string };
    assert.ok(firstClaim.id?.startsWith("clm_"));
    const ledgerMarkdown = run([
      "ledger",
      "export",
      idea.id,
      "--format",
      "md",
    ]);
    assert.equal(ledgerMarkdown.status, 0, ledgerMarkdown.stderr);
    assert.match(ledgerMarkdown.stdout, /\| Claim \|/);

    const blocked = run(["brief", idea.id]);
    assert.equal(blocked.status, 3, "a brief must be blocked before decisions");

    const ask = run(["ask", idea.id]);
    assert.equal(ask.status, 0, ask.stderr);
    const next = JSON.parse(ask.stdout) as {
      question: { blocking?: boolean } | null;
    };
    assert.equal(next.question?.blocking, true);

    const answers: Array<[string, string]> = [
      ["lab.bsl", "1"],
      ["lab.readers", "plate_reader"],
      ["time.summer_weeks", "6"],
      ["success.metric", "detection_limit"],
    ];
    for (const [variable, value] of answers) {
      const answer = run(["answer", idea.id, variable, value]);
      assert.equal(answer.status, 0, answer.stderr);
    }

    const multi = run([
      "answer",
      idea.id,
      "lab.equipment",
      "plate_reader",
      "hplc",
    ]);
    assert.equal(multi.status, 0, multi.stderr);
    const multiValue = JSON.parse(multi.stdout) as { value: unknown };
    assert.deepEqual(multiValue.value, ["plate_reader", "hplc"]);

    const textAnswer = run([
      "answer",
      idea.id,
      "candidate.a",
      "soil biosensor for arsenic",
    ]);
    assert.equal(textAnswer.status, 0, textAnswer.stderr);
    const textValue = JSON.parse(textAnswer.stdout) as { value: unknown };
    assert.equal(textValue.value, "soil biosensor for arsenic");

    const confirm = run(["confirm", idea.id, "--all"]);
    assert.equal(confirm.status, 0, confirm.stderr);

    const decide = run(["decide", idea.id, "--all", "pass", "--reason", "test"]);
    assert.equal(decide.status, 0, decide.stderr);

    const spec = run(["spec", idea.id]);
    assert.equal(spec.status, 0, spec.stderr);
    assert.match(spec.stdout, /## Tests/);
    const specJson = run(["spec", idea.id, "--format", "json"]);
    assert.equal(specJson.status, 0, specJson.stderr);
    const parsedSpec = JSON.parse(specJson.stdout) as { tests: unknown[] };
    assert.ok(parsedSpec.tests.length >= 1);

    const brief = run([
      "brief",
      idea.id,
      "--format",
      "json",
      "--verify",
    ]);
    assert.equal(brief.status, 0, brief.stderr);
    const parsed = JSON.parse(brief.stdout) as {
      unknowns: string[];
      validators: unknown[];
    };
    assert.ok(parsed.unknowns.length >= 1);
    assert.equal(parsed.validators.length, 4);

    const briefHtml = run(["brief", idea.id, "--format", "html"]);
    assert.equal(briefHtml.status, 0, briefHtml.stderr);
    assert.match(briefHtml.stdout, /<!doctype html>/);
  } finally {
    cleanup();
  }
});

test("a select-agent direction is refused by the biosafety screen", () => {
  const captured = run([
    "capture",
    "Bacillus anthracis spore production for aerosol release",
    "--json",
  ]);
  assert.equal(captured.status, 0, captured.stderr);
  const fragmentId = String(
    (JSON.parse(captured.stdout) as { id: string }).id,
  );

  const before = rowCounts();
  const refused = run(["develop", fragmentId, "--json"]);
  assert.equal(refused.status, 1, refused.stderr);
  assert.equal(refused.stdout, "", "a refused develop writes nothing to stdout");
  assert.match(refused.stderr, /biosafety review is required/i);
  assert.equal(
    /anthracis/i.test(refused.stderr),
    false,
    `the refusal must not echo the matched term: ${refused.stderr}`,
  );

  const after = rowCounts();
  assert.deepEqual(
    {
      ideas: after.ideas,
      claims: after.claims,
      gates: after.gates,
      outbox: after.outbox,
    },
    { ideas: 0, claims: 0, gates: 0, outbox: 0 },
    "a refused develop persists no idea, claim or gate",
  );
  // The write path does leave one audit event behind; that is the refusal
  // record, not a persisted idea. The preview path (AC7) writes none at all.
  assert.equal(
    after.events,
    before.events + 1,
    "the refusal records exactly its audit event",
  );

  const db = new DatabaseSync(dbPath);
  try {
    const audit = db
      .prepare(
        "SELECT COUNT(*) AS n FROM events WHERE type = 'biosafety.refused' AND subject = ?",
      )
      .get(fragmentId) as { n: number };
    assert.equal(audit.n, 1, "the refusal is recorded once");
    const developed = db
      .prepare("SELECT COUNT(*) AS n FROM events WHERE type = 'idea.developed'")
      .get() as { n: number };
    assert.equal(developed.n, 0, "a refused develop creates no idea");
  } finally {
    db.close();
  }
});

test("a biosafety refusal carries a machine-readable code", () => {
  const captured = run([
    "capture",
    "Bacillus anthracis spore production for aerosol release",
  ]);
  assert.equal(captured.status, 0, captured.stderr);
  const fragmentId = String((JSON.parse(captured.stdout) as { id: string }).id);

  const json = run(["develop", fragmentId, "--json"]);
  assert.equal(json.status, 1, json.stderr);
  assert.equal(json.stdout, "", "a refused develop writes nothing to stdout");
  const envelope = JSON.parse(json.stderr) as {
    error: {
      code: string;
      message: string;
      details: { category: string; bsl: number };
    };
  };
  assert.equal(envelope.error.code, "BIOSAFETY_BLOCKED");
  assert.equal(envelope.error.details.category, "select_agent");
  assert.ok(
    Number.isInteger(envelope.error.details.bsl) &&
      envelope.error.details.bsl >= 1 &&
      envelope.error.details.bsl <= 4,
    `the envelope carries the BSL level: ${json.stderr}`,
  );
  assert.match(envelope.error.message, /biosafety review is required/i);
  assert.equal(
    /anthracis/i.test(json.stderr),
    false,
    `the JSON envelope must not echo the matched term: ${json.stderr}`,
  );

  const plain = run(["develop", fragmentId]);
  assert.equal(plain.status, 1, plain.stderr);
  assert.equal(plain.stdout, "", "a refused develop writes nothing to stdout");
  assert.match(
    plain.stderr,
    /BIOSAFETY_BLOCKED: select_agent/,
    `the plain refusal must name the code and category: ${plain.stderr}`,
  );
  assert.equal(
    /anthracis/i.test(plain.stderr),
    false,
    `the plain refusal must not echo the matched term: ${plain.stderr}`,
  );

  const db = new DatabaseSync(dbPath);
  try {
    const events = db
      .prepare(
        "SELECT data FROM events WHERE type = 'biosafety.refused' AND subject = ?",
      )
      .all(fragmentId) as Array<{ data: string }>;
    assert.equal(events.length, 2, "each refusal is recorded exactly once");
    for (const event of events) {
      const data = JSON.parse(event.data) as Record<string, unknown>;
      assert.deepEqual(
        Object.keys(data).sort(),
        ["bsl", "category"],
        "the bus event stays content-free",
      );
    }
  } finally {
    db.close();
  }
});

test("memory search defaults to unscoped and only scopes with --owner", () => {
  const captured = run(["capture", "biosensor capture regression"]);
  assert.equal(captured.status, 0, captured.stderr);
  const fragmentId = String(
    (JSON.parse(captured.stdout) as { id: string }).id,
  );

  const unscoped = run(["memory", "search", "biosensor"]);
  assert.equal(unscoped.status, 0, unscoped.stderr);
  const unscopedHits = (
    JSON.parse(unscoped.stdout) as { hits: { type: string; id: string }[] }
  ).hits;
  assert.ok(
    unscopedHits.some((hit) => hit.id === fragmentId),
    "a captured fragment with no edge yet must stay visible without --owner",
  );

  const scoped = run(["memory", "search", "biosensor", "--owner", "local"]);
  assert.equal(scoped.status, 0, scoped.stderr);
  const scopedHits = (
    JSON.parse(scoped.stdout) as { hits: { type: string; id: string }[] }
  ).hits;
  assert.equal(
    scopedHits.some((hit) => hit.id === fragmentId),
    false,
    "--owner scopes to that owner's graph, and this node has no edge",
  );
});

// `--json` is a per-command promise, not a global one (#153). A command that
// answers JSON prints one parseable document; a refusal writes plain text on
// stderr with empty stdout, with one exception: `develop --json` answers a
// biosafety refusal as a JSON envelope (`:261-327` pins both that envelope and
// the plain form). This test also pins the four success envelopes, the blocked
// brief/spec exit-3 form and the missing-id form, and records each command it
// pins in `pinnedEnvelopeCommands`; the `#280` test at the end of this file
// reads docs/api.md and fails when a table row is deleted or renamed. The
// `brief --format json` row's success document is pinned by the earlier
// `capture -> develop -> confirm -> decide -> brief` test (`:193-206`), and the
// remaining failure paths are review-checked, not test-enforced.
test("--json is a per-command contract and failures stay plain text", () => {
  try {
    const captured = run([
      "capture",
      "json contract heavy metal biosensor",
      "--json",
    ]);
    assert.equal(captured.status, 0, captured.stderr);
    const fragment = JSON.parse(captured.stdout) as {
      id: string;
      status: string;
    };
    assert.equal(fragment.status, "captured");
    pinEnvelope("capture");
    assert.match(fragment.id, /^frg_/);

    const developed = run(["develop", fragment.id, "--json"]);
    assert.equal(developed.status, 0, developed.stderr);
    const idea = JSON.parse(developed.stdout) as {
      id: string;
      blocking: string[];
    };
    assert.match(idea.id, /^idea_/);
    assert.ok(Array.isArray(idea.blocking), "develop --json lists the blockers");
    pinEnvelope("develop");

    // `brief` is the column-blocked case below; `constraints` and `ledger export`
    // are the two commands that answer in JSON on a fresh idea.
    const constraints = run(["constraints", idea.id, "--json"]);
    assert.equal(constraints.status, 0, constraints.stderr);
    const constraintBody = JSON.parse(constraints.stdout) as { idea_id: string };
    assert.equal(constraintBody.idea_id, idea.id);
    pinEnvelope("constraints");

    const ledger = run(["ledger", "export", idea.id, "--json"]);
    assert.equal(ledger.status, 0, ledger.stderr);
    const claims = ledger.stdout
      .trim()
      .split("\n")
      .filter((line) => line !== "")
      .map((line) => JSON.parse(line) as { id: string });
    assert.ok(claims.length > 0, "a fresh idea still exports its claims");
    pinEnvelope("ledger export");
    for (const claim of claims) {
      assert.match(claim.id, /^clm_/, `ledger export is JSON Lines: ${claim}`);
    }

    // A blocked compile is a domain outcome, not a transport error: exit 3, no
    // stdout, a plain-text reason on stderr. No JSON envelope is invented for it.
    const brief = run(["brief", idea.id, "--format", "json"]);
    assert.equal(brief.status, 3, brief.stderr);
    pinEnvelope("brief");
    assert.equal(brief.stdout, "", "a blocked brief writes nothing to stdout");
    assert.match(brief.stderr, /^blocking constraints:\n/);
    assert.equal(
      brief.stderr.trimStart().startsWith("{"),
      false,
      `a blocked brief is not a JSON envelope: ${brief.stderr}`,
    );

    const spec = run(["spec", idea.id, "--format", "json"]);
    assert.equal(spec.status, 3, spec.stderr);
    assert.equal(spec.stdout, "", "a blocked spec writes nothing to stdout");
    assert.match(spec.stderr, /^spec blocked:\n/);
    assert.equal(
      spec.stderr.trimStart().startsWith("{"),
      false,
      `a blocked spec is not a JSON envelope: ${spec.stderr}`,
    );

    // A lookup miss stays plain text at exit 2, `--json` or not; the only command
    // that answers an error in JSON today is a biosafety refusal (#186).
    const missingIdea = run(["show", "idea_nope", "--json"]);
    assert.equal(missingIdea.status, 2, missingIdea.stderr);
    assert.equal(missingIdea.stdout, "");
    assert.match(missingIdea.stderr, /^idea not found: idea_nope\n?$/);

    const missingFragment = run(["develop", "frg_nope", "--json"]);
    assert.equal(missingFragment.status, 2, missingFragment.stderr);
    assert.equal(missingFragment.stdout, "");
    assert.match(missingFragment.stderr, /^fragment not found: frg_nope\n?$/);
  } finally {
    cleanup();
  }
});

test("a missing idea or fragment exits 2, not 1", () => {
  try {
    const missingIdea = run(["show", "idea_nope"]);
    assert.equal(missingIdea.status, 2, missingIdea.stderr);
    assert.match(missingIdea.stderr, /idea not found: idea_nope/);

    const missingFragment = run(["develop", "frg_nope"]);
    assert.equal(missingFragment.status, 2, missingFragment.stderr);
    assert.match(missingFragment.stderr, /fragment not found: frg_nope/);
  } finally {
    cleanup();
  }
});

test("a contradicted claim blocks the CLI brief with its own code", () => {
  // The entry points share one pipeline: no bypass flag on `brief`, so the
  // blocking judgement must surface here as exit 3 and a code a script can key
  // on, distinct from `UNSUPPORTED_CLAIMS`.
  try {
    const capture = run(["capture", "soil biosensor for heavy metals"]);
    assert.equal(capture.status, 0, capture.stderr);
    const fragment = JSON.parse(capture.stdout) as { id: string };

    const develop = run(["develop", fragment.id]);
    assert.equal(develop.status, 0, develop.stderr);
    const idea = JSON.parse(develop.stdout) as { id: string };

    const answers: Array<[string, string]> = [
      ["lab.bsl", "1"],
      ["lab.readers", "plate_reader"],
      ["time.summer_weeks", "6"],
      ["success.metric", "detection_limit"],
    ];
    for (const [variable, value] of answers) {
      const answer = run(["answer", idea.id, variable, value]);
      assert.equal(answer.status, 0, answer.stderr);
    }
    const decide = run(["decide", idea.id, "--all", "pass", "--reason", "test"]);
    assert.equal(decide.status, 0, decide.stderr);
    const confirm = run(["confirm", idea.id, "--all"]);
    assert.equal(confirm.status, 0, confirm.stderr);

    const db = new DatabaseSync(dbPath);
    try {
      const rows = db
        .prepare("SELECT id, data FROM claims WHERE idea_id = ?")
        .all(idea.id) as Array<{ id: string; data: string }>;
      assert.ok(rows.length > 0, "develop must store at least one claim");
      for (const row of rows) {
        const stored = JSON.parse(row.data) as {
          contradictions?: unknown[];
        };
        stored.contradictions = [
          ...(stored.contradictions ?? []),
          {
            kind: "paper",
            url: "https://example.org/contradiction",
            span: "the chassis does not grow at 45 degrees",
            accessed_at: "2026-12-01T00:00:00Z",
          },
        ];
        db.prepare(
          "UPDATE claims SET status = ?, data = ? WHERE id = ?",
        ).run(
          "contradicted",
          JSON.stringify({
            ...stored,
            status: "contradicted",
            verifier: "contradiction-v1",
            verified_at: "2026-12-01T00:00:00Z",
          }),
          row.id,
        );
      }
    } finally {
      db.close();
    }

    const brief = run(["brief", idea.id]);
    assert.equal(brief.status, 3, brief.stderr);
    assert.equal(brief.stdout, "", "a blocked brief writes nothing to stdout");
    assert.match(brief.stderr, /CONTRADICTED_CLAIMS: clm_/);
  } finally {
    cleanup();
  }
});

test("develop --preview prints the request it would send and writes nothing", () => {
  try {
    const env = { ...modelEnv, LATENT_MODEL_SEND_PRIVATE: "true" };
    const captured = runEnv(env, ["capture", "soil biosensor for heavy metals"]);
    assert.equal(captured.status, 0, captured.stderr);
    const id = (JSON.parse(captured.stdout) as { id: string }).id;
    const preview = runEnv(env, ["develop", id, "--preview"]);
    assert.equal(preview.status, 0, preview.stderr);
    const parsed = JSON.parse(preview.stdout) as {
      provider: string;
      model: string;
      system: string;
      user: string;
      fields: Array<{ name: string; included: boolean; bytes: number }>;
      redaction: string;
    };
    assert.deepEqual(Object.keys(parsed).sort(), [
      "fields",
      "model",
      "provider",
      "redaction",
      "system",
      "user",
    ]);
    assert.equal(parsed.provider, "example.test");
    assert.equal(parsed.model, "test-model");
    assert.match(parsed.system, /reconstruction engine/);
    assert.match(parsed.user, /^Vertical: igem$/m);
    assert.equal(parsed.redaction, "not implemented (#205)");
    assert.equal(parsed.fields.length, 7);
    assert.ok(parsed.fields.every((field) => field.included && field.bytes > 0));
    // A preview is a read: no idea, claim or gate row, and no send.
    assert.deepEqual(rowCounts(), {
      ideas: 0,
      claims: 0,
      gates: 0,
      events: 1,
      outbox: 0,
    });
  } finally {
    cleanup();
  }
});

test("a gate decision writes one gate.decided event and its outbox row (#281)", () => {
  // A decision that leaves no ledger event cannot be replayed, audited or
  // retried; a decision whose outbox row is missing never leaves the machine.
  // The CLI is the human surface, so the pair of writes is pinned from here.
  try {
    const captured = run(["capture", "gate event guard sample"]);
    assert.equal(captured.status, 0, captured.stderr);
    const fragment = JSON.parse(captured.stdout) as { id: string };

    const developed = run(["develop", fragment.id, "--json"]);
    assert.equal(developed.status, 0, developed.stderr);
    const idea = JSON.parse(developed.stdout) as {
      id: string;
      gates: Array<{ id: string; status: string }>;
    };
    const gate = idea.gates[0];
    assert.ok(gate, "a developed idea carries at least one gate");

    const decided = run(["decide", idea.id, gate.id, "pass"]);
    assert.equal(decided.status, 0, decided.stderr);
    const printed = JSON.parse(decided.stdout) as {
      gates: Array<{ id: string; status: string; decided_by: string }>;
    };
    const chosen = printed.gates.find((g) => g.id === gate.id);
    assert.equal(chosen?.decided_by, "human");

    const db = new DatabaseSync(dbPath);
    try {
      const events = db
        .prepare(
          "SELECT id, data FROM events WHERE type = ? AND subject = ?",
        )
        .all("gate.decided", idea.id) as Array<{ id: string; data: string }>;
      assert.equal(events.length, 1, "one decision writes exactly one ledger event");
      const event = events[0];
      assert.ok(event, "the single event is readable");
      const data = JSON.parse(event.data) as {
        gate_id: string;
        status: string;
        decided_by: string;
      };
      assert.equal(data.gate_id, gate.id);
      assert.equal(data.status, chosen?.status);
      assert.equal(data.decided_by, "human");

      const queued = db
        .prepare("SELECT COUNT(*) AS n FROM outbox WHERE event_id = ?")
        .get(event.id) as { n: number };
      assert.equal(queued.n, 1, "the decision leaves a pending outbox row");
    } finally {
      db.close();
    }
  } finally {
    cleanup();
  }
});


test("develop --preview drops an excluded field without a placeholder", () => {
  try {
    const env = { ...modelEnv, LATENT_MODEL_SEND_PRIVATE: "true" };
    const captured = runEnv(env, ["capture", "a sketch of a cheap pH meter"]);
    const id = (JSON.parse(captured.stdout) as { id: string }).id;
    const preview = runEnv(env, [
      "develop",
      id,
      "--preview",
      "--exclude",
      "rules",
      "--exclude",
      "fragment",
    ]);
    assert.equal(preview.status, 0, preview.stderr);
    const parsed = JSON.parse(preview.stdout) as {
      user: string;
      fields: Array<{ name: string; included: boolean }>;
    };
    assert.ok(!parsed.user.includes("Rules:"), "the excluded rules section survived");
    assert.ok(!parsed.user.includes("cheap pH meter"), "the excluded fragment survived");
    assert.ok(!parsed.user.endsWith("\n"), "an excluded tail left a blank line");
    const dropped = parsed.fields.filter((field) => !field.included).map((f) => f.name);
    assert.deepEqual(dropped.sort(), ["fragment", "rules"]);
  } finally {
    cleanup();
  }
});

test("develop --preview refuses an unknown field name", () => {
  try {
    const env = { ...modelEnv, LATENT_MODEL_SEND_PRIVATE: "true" };
    const captured = runEnv(env, ["capture", "a sample with an unknown field"]);
    const id = (JSON.parse(captured.stdout) as { id: string }).id;
    const preview = runEnv(env, ["develop", id, "--preview", "--exclude", "nope"]);
    assert.equal(preview.status, 1);
    assert.match(preview.stderr, /unknown --exclude field: nope/);
    assert.equal(preview.stdout.trim(), "");
  } finally {
    cleanup();
  }
});

test("develop --preview refuses a private fragment before showing a payload", () => {
  try {
    const captured = runEnv(modelEnv, ["capture", "private sample, must not leave"]);
    const id = (JSON.parse(captured.stdout) as { id: string }).id;
    const preview = runEnv(modelEnv, ["develop", id, "--preview"]);
    assert.equal(preview.status, 1);
    assert.match(preview.stderr, /Refusing to send a private fragment/);
    assert.ok(!preview.stdout.includes("Vertical: igem"), "a blocked payload was printed");
  } finally {
    cleanup();
  }
});

test("develop --preview explains the template reconstructor has no bytes", () => {
  try {
    const captured = run(["capture", "a template-mode sample"]);
    const id = (JSON.parse(captured.stdout) as { id: string }).id;
    const preview = run(["develop", id, "--preview"]);
    assert.equal(preview.status, 1);
    assert.match(preview.stderr, /--preview needs a model provider/);
  } finally {
    cleanup();
  }
});

test("develop --preview refuses a select-agent fragment before showing any bytes", () => {
  try {
    const captured = run([
      "capture",
      "Bacillus anthracis spore production for aerosol release",
      "--json",
    ]);
    assert.equal(captured.status, 0, captured.stderr);
    const fragmentId = String(
      (JSON.parse(captured.stdout) as { id: string }).id,
    );
    // The write path refuses first; that code is the reference verdict.
    const develop = run(["develop", fragmentId]);
    assert.equal(develop.status, 1, develop.stdout);
    const verdict = /BIOSAFETY_BLOCKED: ([a-z_]+)/.exec(develop.stderr)?.[1];
    assert.ok(verdict, `the write path must refuse: ${develop.stderr}`);
    // `--preview` shows the bytes a send would carry; it must run the same
    // admission decision, or the refusal is bypassable by not writing (#318).
    const preview = run(["develop", fragmentId, "--preview"]);
    assert.equal(preview.status, 1, preview.stdout);
    assert.equal(preview.stdout, "", "a refused preview printed the payload");
    assert.match(preview.stderr, new RegExp(`BIOSAFETY_BLOCKED: ${verdict}`));
    assert.equal(
      /anthracis/i.test(preview.stderr),
      false,
      `the refusal must not echo the matched term: ${preview.stderr}`,
    );
  } finally {
    cleanup();
  }
});

test("develop --preview leaves the ledger untouched on a refusal and on a cleared run (#282 AC7)", () => {
  // AC7: a refused preview must not write `events`/`outbox`; the same fragment
  // then cleared by `--bsl 2` is just as read-only. Both counts are pinned
  // against the state capture left behind, so a preview that persists an idea,
  // a gate or an audit row fails here even though its stdout still looks right.
  try {
    const env = { ...modelEnv, LATENT_MODEL_SEND_PRIVATE: "true" };
    const captured = runEnv(
      env,
      [
        "capture",
        "sars-cov-2 surveillance sampling for a teaching lab",
        "--json",
      ],
    );
    assert.equal(captured.status, 0, captured.stderr);
    const fragmentId = String(
      (JSON.parse(captured.stdout) as { id: string }).id,
    );
    const baseline = rowCounts();
    assert.deepEqual(baseline, {
      ideas: 0,
      claims: 0,
      gates: 0,
      events: 1,
      outbox: 0,
    });

    const refused = runEnv(env, ["develop", fragmentId, "--preview"]);
    assert.equal(refused.status, 1, refused.stdout);
    assert.equal(refused.stdout, "", "a refused preview printed the payload");
    assert.match(refused.stderr, /BIOSAFETY_BLOCKED: pathogen/);
    assert.deepEqual(
      rowCounts(),
      baseline,
      "a refused preview wrote ledger rows",
    );

    const cleared = runEnv(env, [
      "develop",
      fragmentId,
      "--preview",
      "--bsl",
      "2",
    ]);
    assert.equal(cleared.status, 0, cleared.stderr);
    assert.ok(
      cleared.stdout.length > 0,
      "a cleared preview must print the payload",
    );
    assert.deepEqual(
      rowCounts(),
      baseline,
      "a cleared preview wrote ledger rows",
    );
  } finally {
    cleanup();
  }
});

test("develop --preview applies the same --bsl bar as the write path", () => {
  try {
    const captured = run([
      "capture",
      "sars-cov-2 surveillance sampling for a teaching lab",
      "--json",
    ]);
    assert.equal(captured.status, 0, captured.stderr);
    const fragmentId = String(
      (JSON.parse(captured.stdout) as { id: string }).id,
    );
    // The write path refuses a BSL-2 pathogen for a BSL-1 team.
    const write = run(["develop", fragmentId]);
    assert.equal(write.status, 1, write.stdout);
    assert.match(write.stderr, /BIOSAFETY_BLOCKED: pathogen/);
    // The preview is the same decision: bytes a send would carry are bytes the
    // screen has already cleared, and the default bar is the same on both.
    const preview = run(["develop", fragmentId, "--preview"]);
    assert.equal(preview.status, 1, preview.stdout);
    assert.equal(preview.stdout, "", "a refused preview printed the payload");
    assert.match(preview.stderr, /BIOSAFETY_BLOCKED: pathogen/);
    // `--bsl` means the same thing on the preview: declaring BSL-2 clears the
    // screen, so the run stops for the missing model provider instead.
    const cleared = run(["develop", fragmentId, "--preview", "--bsl", "2"]);
    assert.equal(cleared.status, 1, cleared.stdout);
    assert.match(cleared.stderr, /--preview needs a model provider/);
    assert.equal(
      /BIOSAFETY_BLOCKED/.test(cleared.stderr),
      false,
      `a BSL-2 team was still refused by the preview: ${cleared.stderr}`,
    );
    // One validator on both paths, so an impossible level fails the same way.
    const bad = run(["develop", fragmentId, "--preview", "--bsl", "9"]);
    assert.equal(bad.status, 1);
    assert.match(bad.stderr, /--bsl must be an integer from 1 to 4/);
  } finally {
    cleanup();
  }
});

test("develop refuses --exclude without --preview instead of quietly ignoring it", () => {
  try {
    const captured = run(["capture", "a rules-exclusion sample", "--json"]);
    assert.equal(captured.status, 0, captured.stderr);
    const fragmentId = String(
      (JSON.parse(captured.stdout) as { id: string }).id,
    );
    // `--exclude` is documented for `--preview`. On the write path it used to
    // be dropped on the floor, so a caller believed the fragment was excluded
    // while the send still carried it. Refusing is the only honest answer.
    const ignored = run(["develop", fragmentId, "--exclude", "rules"]);
    assert.equal(
      ignored.status,
      1,
      `--exclude was silently ignored: ${ignored.stdout}${ignored.stderr}`,
    );
    assert.match(ignored.stderr, /--exclude only applies to --preview/);
  } finally {
    cleanup();
  }
});

test("the --json table lists exactly the commands the envelope test pins (#280)", () => {
  // The table says nothing in it is aspirational, but its row set had no tie to
  // the binary: deleting the `latent constraints` row still left `pnpm check`
  // green. The rows must equal what the envelope test above actually pins, in
  // both directions — a deleted row and a renamed command both fail here.
  const doc = readFileSync(join(root, "docs/api.md"), "utf8");
  const lines = doc.split("\n");
  const header = lines.findIndex((line) =>
    line.startsWith("| Command | `--json` output |"),
  );
  assert.ok(header >= 0, "docs/api.md still carries the --json table");
  // The table is the header, the separator and its rows; any other table in the
  // file (the command list, the exit codes) is out of scope.
  const table: string[] = [];
  for (const line of lines.slice(header + 2)) {
    if (!line.startsWith("|")) break;
    table.push(line);
  }
  const rows = table.filter((line) => line.startsWith("| `latent "));
  assert.ok(rows.length > 0, "the --json table has command rows");
  for (const row of table) {
    assert.ok(
      row.startsWith("| `latent ") || row.startsWith("| any command, missing id |"),
      `every --json row is a command or the missing-id row: ${row}`,
    );
  }

  const documented: string[] = [];
  for (const row of rows) {
    const firstCell = row.split("|")[1]?.trim() ?? "";
    const match = /^`latent\s+([a-z][a-z ]*?)(?:\s+<|\s+--|`)/.exec(firstCell);
    assert.ok(match?.[1], `a table row starts with a backticked command: ${row}`);
    documented.push(match[1].trim());
  }

  // `any command, missing id` names the missing-id form, not a command: the
  // table must keep it, and it is never pinned as one.
  assert.ok(
    doc.includes("| any command, missing id |"),
    "the table keeps its `any command, missing id` row",
  );

  assert.ok(
    pinnedEnvelopeCommands.length > 0,
    "the envelope test must run before this check",
  );

  const missingRow = pinnedEnvelopeCommands.filter(
    (command) => !documented.includes(command),
  );
  assert.deepEqual(
    missingRow,
    [],
    `docs/api.md has no --json row for: ${missingRow.join(", ")}`,
  );

  const unpinned = documented.filter(
    (command) => !pinnedEnvelopeCommands.includes(command),
  );
  assert.deepEqual(
    unpinned,
    [],
    `docs/api.md promises a --json form that nothing pins: ${unpinned.join(", ")}`,
  );
});

test("the parser: `=` values, `--`, `-h` and a global flag before the command", () => {
  try {
    // `--flag=value` is one token, and a boolean accepts an explicit value.
    const equals = run(["audit", "retention", "--json=true"]);
    assert.equal(equals.status, 0, equals.stderr);
    assert.equal(
      (JSON.parse(equals.stdout) as { window_days: number }).window_days,
      90,
    );
    const explicitFalse = run(["audit", "retention", "--json=false"]);
    assert.equal(explicitFalse.status, 0, explicitFalse.stderr);

    // `--` ends flag parsing: the next token is text even though it looks like
    // a flag, and `capture` without text would have been a usage error.
    const dashed = run(["capture", "--", "--json"]);
    assert.equal(dashed.status, 0, dashed.stderr);
    const dashedId = (JSON.parse(dashed.stdout) as { id: string }).id;
    const shown = run(["show", dashedId]);
    assert.equal(shown.status, 0, shown.stderr);
    assert.equal((JSON.parse(shown.stdout) as { content: string }).content, "--json");

    // `-h` and `--help` are the same thing, and a global flag may precede the
    // command: `latent --json show …` used to be "unknown command: --json".
    const shortHelp = run(["-h"]);
    assert.equal(shortHelp.status, 0, shortHelp.stderr);
    assert.match(shortHelp.stdout, /^latent — /);
    const longHelp = run(["--help"]);
    assert.equal(longHelp.status, 0, longHelp.stderr);
    const globalFirst = run(["--json", "show", dashedId]);
    assert.equal(globalFirst.status, 0, globalFirst.stderr);
    assert.equal((JSON.parse(globalFirst.stdout) as { id: string }).id, dashedId);

    // A flag the command does not declare is refused, not swallowed: `--bsl`
    // belongs to `develop`, and a typo must not leave the operator believing
    // the command they typed is the one that ran.
    const wrongFlag = run(["capture", "hi", "--bsl", "1"]);
    assert.equal(wrongFlag.status, 1, wrongFlag.stderr);
    assert.match(wrongFlag.stderr, /unknown flag: --bsl/);
    const shortOption = run(["capture", "hi", "-x"]);
    assert.equal(shortOption.status, 1, shortOption.stderr);
    assert.match(shortOption.stderr, /unknown option: -x/);
    const emptyFlag = run(["capture", "hi", "--=x"]);
    assert.equal(emptyFlag.status, 1, emptyFlag.stderr);

    // A non-boolean `--flag=value` carries its value into the command: this is
    // the branch `#186` is about, and without this assertion deleting it would
    // leave `pnpm check` green (`--owner=alice` would fall into the boolean
    // arity check instead).
    const equalsValue = run(["memory", "search", "q", "--owner=alice"]);
    assert.equal(equalsValue.status, 0, equalsValue.stderr);
    assert.equal(
      (JSON.parse(equalsValue.stdout) as { owner_id: string }).owner_id,
      "alice",
    );

    // A typo with no command left must not print the banner and exit 0: that is
    // how `latent --nope` used to look like a successful run.
    const noCommand = run(["--nope"]);
    assert.equal(noCommand.status, 1, noCommand.stderr);
    assert.match(noCommand.stderr, /unknown flag: --nope/);
    // `--typo show <id>` swallows `show` as the flag's value, so the command is
    // the id; the flag is still undeclared and must be refused.
    const swallowed = run(["--typo", "show", dashedId]);
    assert.equal(swallowed.status, 1, swallowed.stderr);
    assert.match(swallowed.stderr, /unknown flag: --typo/);
  } finally {
    cleanup();
  }
});
