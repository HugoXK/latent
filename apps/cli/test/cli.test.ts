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

/**
 * Unwraps the one success shape. Every command that answers JSON now prints
 * `{ok:true, command, data}`, so a test that reads a field from stdout goes
 * through here and a shape change fails in one place instead of fifteen.
 */
function dataOf<T>(stdout: string, command: string): T {
  const envelope = JSON.parse(stdout) as {
    ok: boolean;
    command: string;
    data: T;
  };
  assert.equal(envelope.ok, true, `expected a success envelope: ${stdout}`);
  assert.equal(envelope.command, command);
  return envelope.data;
}

function failureOf(stderr: string): {
  ok: boolean;
  command: string;
  error: { code: string; message: string; details?: Record<string, unknown> };
} {
  return JSON.parse(stderr) as {
    ok: boolean;
    command: string;
    error: { code: string; message: string; details?: Record<string, unknown> };
  };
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

// Commands the exhaustive envelope test (stacked PR) pins, recorded where the
// assertion is made; the `--json` table test reads this list, so a deleted or
// renamed docs row fails CI instead of only the prose going stale.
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
    const parsed = dataOf<{ id: string; illustrative: boolean }>(
      valid.stdout,
      "eval validate",
    );
    assert.equal(parsed.id, "replay_igem-illustrative-001");
    assert.equal(parsed.illustrative, true);

    const invalid = run([
      "eval",
      "validate",
      "data/replay/fixtures/invalid/leak-seed.json",
      "--json",
    ]);
    assert.equal(invalid.status, 1, invalid.stderr);
    assert.equal(invalid.stdout, "", "an invalid case writes nothing to stdout");
    const refusal = failureOf(invalid.stderr);
    assert.equal(refusal.ok, false);
    assert.equal(refusal.command, "eval validate");
    assert.equal(refusal.error.code, "INVALID_REPLAY_CASE");
    const reported = refusal.error.details?.issues as Array<{ code: string }>;
    assert.ok(reported.some((issue) => issue.code === "SEED_LEAK"));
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
    const parsed = dataOf<{
      case_id: string;
      candidate: { seed_found: boolean };
      passed: boolean;
    }>(result.stdout, "eval replay");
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
    const fragment = dataOf<{ id: string }>(capture.stdout, "capture");

    const develop = run(["develop", fragment.id]);
    assert.equal(develop.status, 0, develop.stderr);
    const idea = dataOf<{ id: string }>(develop.stdout, "develop");

    pinEnvelope("capture");
    pinEnvelope("develop");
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
    pinEnvelope("ledger export");

    const blocked = run(["brief", idea.id]);
    assert.equal(blocked.status, 3, "a brief must be blocked before decisions");

    const ask = run(["ask", idea.id]);
    assert.equal(ask.status, 0, ask.stderr);
    const next = dataOf<{ question: { blocking?: boolean } | null }>(
      ask.stdout,
      "ask",
    );
    assert.equal(next.question?.blocking, true);
    pinEnvelope("ask");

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
    const multiValue = dataOf<{ value: unknown }>(multi.stdout, "answer");
    assert.deepEqual(multiValue.value, ["plate_reader", "hplc"]);

    const textAnswer = run([
      "answer",
      idea.id,
      "candidate.a",
      "soil biosensor for arsenic",
    ]);
    assert.equal(textAnswer.status, 0, textAnswer.stderr);
    const textValue = dataOf<{ value: unknown }>(textAnswer.stdout, "answer");
    assert.equal(textValue.value, "soil biosensor for arsenic");
    pinEnvelope("answer");

    const confirm = run(["confirm", idea.id, "--all"]);
    assert.equal(confirm.status, 0, confirm.stderr);
    dataOf(confirm.stdout, "confirm");
    pinEnvelope("confirm");

    const decide = run(["decide", idea.id, "--all", "pass", "--reason", "test"]);
    assert.equal(decide.status, 0, decide.stderr);
    dataOf(decide.stdout, "decide");
    pinEnvelope("decide");

    const spec = run(["spec", idea.id]);
    assert.equal(spec.status, 0, spec.stderr);
    assert.match(spec.stdout, /## Tests/);
    const specJson = run(["spec", idea.id, "--format", "json"]);
    assert.equal(specJson.status, 0, specJson.stderr);
    const parsedSpec = JSON.parse(specJson.stdout) as { tests: unknown[] };
    assert.ok(parsedSpec.tests.length >= 1);
    const specEnvelope = run(["spec", idea.id, "--json"]);
    assert.equal(specEnvelope.status, 0, specEnvelope.stderr);
    const specData = dataOf<{ tests: unknown[] }>(specEnvelope.stdout, "spec");
    assert.ok(specData.tests.length >= 1);
    pinEnvelope("spec");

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

    const briefEnvelope = run(["brief", idea.id, "--json"]);
    assert.equal(briefEnvelope.status, 0, briefEnvelope.stderr);
    const briefData = dataOf<{ validators: unknown[] }>(
      briefEnvelope.stdout,
      "brief",
    );
    assert.equal(briefData.validators.length, 4);
    pinEnvelope("brief");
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
  const fragmentId = dataOf<{ id: string }>(captured.stdout, "capture").id;

  const before = rowCounts();
  const refused = run(["develop", fragmentId, "--json"]);
  assert.equal(refused.status, 1, refused.stderr);
  assert.equal(refused.stdout, "", "a refused develop writes nothing to stdout");
  assert.equal(
    failureOf(refused.stderr).error.code,
    "BIOSAFETY_BLOCKED",
    `the refusal carries its code: ${refused.stderr}`,
  );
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
  const fragmentId = dataOf<{ id: string }>(captured.stdout, "capture").id;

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
  const fragmentId = dataOf<{ id: string }>(captured.stdout, "capture").id;

  const unscoped = run(["memory", "search", "biosensor"]);
  assert.equal(unscoped.status, 0, unscoped.stderr);
  const unscopedHits = dataOf<{ hits: { type: string; id: string }[] }>(
    unscoped.stdout,
    "memory search",
  ).hits;
  assert.ok(
    unscopedHits.some((hit) => hit.id === fragmentId),
    "a captured fragment with no edge yet must stay visible without --owner",
  );

  const scoped = run(["memory", "search", "biosensor", "--owner", "local"]);
  assert.equal(scoped.status, 0, scoped.stderr);
  const scopedHits = dataOf<{ hits: { type: string; id: string }[] }>(
    scoped.stdout,
    "memory search",
  ).hits;
  assert.equal(
    scopedHits.some((hit) => hit.id === fragmentId),
    false,
    "--owner scopes to that owner's graph, and this node has no edge",
  );
});

// `--json` is one shape for every command (#186): success prints
// `{ok:true, command, data}` and a refusal prints an envelope on stderr with an
// empty stdout. A document (`brief`/`spec` with `--format`, `ledger export`
// JSONL, `eval replay --format md`) is the exception: it is printed as that
// document, because a Markdown brief wrapped in JSON is not a brief any more.
// This test also pins the argument syntax #186 defines, and records every
// command it pins in `pinnedEnvelopeCommands`; the two tests after it tie that
// list to `HELP` and to the `--json` table in `docs/api.md`, so a command that
// grows or loses an envelope cannot pass silently.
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
    const fragment = dataOf<{ id: string }>(capture.stdout, "capture");

    const develop = run(["develop", fragment.id]);
    assert.equal(develop.status, 0, develop.stderr);
    const idea = dataOf<{ id: string }>(develop.stdout, "develop");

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
    const id = dataOf<{ id: string }>(captured.stdout, "capture").id;
    const preview = runEnv(env, ["develop", id, "--preview"]);
    assert.equal(preview.status, 0, preview.stderr);
    const parsed = dataOf<{
      provider: string;
      model: string;
      system: string;
      user: string;
      fields: Array<{ name: string; included: boolean; bytes: number }>;
      redaction: string;
    }>(preview.stdout, "develop");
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
    const fragment = dataOf<{ id: string }>(captured.stdout, "capture");

    const developed = run(["develop", fragment.id, "--json"]);
    assert.equal(developed.status, 0, developed.stderr);
    const idea = dataOf<{
      id: string;
      gates: Array<{ id: string; status: string }>;
    }>(developed.stdout, "develop");
    const gate = idea.gates[0];
    assert.ok(gate, "a developed idea carries at least one gate");

    const decided = run(["decide", idea.id, gate.id, "pass"]);
    assert.equal(decided.status, 0, decided.stderr);
    const printed = dataOf<{
      gates: Array<{ id: string; status: string; decided_by: string }>;
    }>(decided.stdout, "decide");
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

test("the parser: `=` values, `--`, `-h` and a global flag before the command", () => {
  try {
    // `--flag=value` is one token, and a boolean accepts an explicit value.
    const equals = run(["audit", "retention", "--json=true"]);
    assert.equal(equals.status, 0, equals.stderr);
    assert.equal(
      (dataOf<{ window_days: number }>(equals.stdout, "audit retention")).window_days,
      90,
    );
    const explicitFalse = run(["audit", "retention", "--json=false"]);
    assert.equal(explicitFalse.status, 0, explicitFalse.stderr);

    // `--` ends flag parsing: the next token is text even though it looks like
    // a flag, and `capture` without text would have been a usage error.
    const dashed = run(["capture", "--", "--json"]);
    assert.equal(dashed.status, 0, dashed.stderr);
    const dashedId = dataOf<{ id: string }>(dashed.stdout, "capture").id;
    const shown = run(["show", dashedId]);
    assert.equal(shown.status, 0, shown.stderr);
    assert.equal(dataOf<{ content: string }>(shown.stdout, "show").content, "--json");

    // `-h` and `--help` are the same thing, and a global flag may precede the
    // command: `latent --json show …` used to be "unknown command: --json".
    const shortHelp = run(["-h"]);
    assert.equal(shortHelp.status, 0, shortHelp.stderr);
    assert.match(shortHelp.stdout, /^latent — /);
    const longHelp = run(["--help"]);
    assert.equal(longHelp.status, 0, longHelp.stderr);
    const globalFirst = run(["--json", "show", dashedId]);
    assert.equal(globalFirst.status, 0, globalFirst.stderr);
    assert.equal(dataOf<{ id: string }>(globalFirst.stdout, "show").id, dashedId);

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
      dataOf<{ owner_id: string }>(equalsValue.stdout, "memory search").owner_id,
      "alice",
    );

    // A refusal raised *inside* the parser still names its command: no flags are
    // parsed yet, so the name has to come from argv (`#324` B2).
    const arity = run(["--json", "confirm", "idea_x", "--all=alice"]);
    assert.equal(arity.status, 1, arity.stderr);
    const arityFailure = failureOf(arity.stderr);
    assert.equal(arityFailure.command, "confirm");
    assert.equal(arityFailure.error.code, "USAGE");

    // A typo with no command left must not print the banner and exit 0: that is
    // how `latent --nope` used to look like a successful run.
    const noCommand = run(["--nope"]);
    assert.equal(noCommand.status, 1, noCommand.stderr);
    assert.match(noCommand.stderr, /unknown flag: --nope/);
    assert.equal(noCommand.stdout, "", "a refusal prints no banner on stdout");

    // The same typo next to `--help` is still a refusal: validation runs before
    // the help return, so asking for the banner does not excuse a bad flag.
    const helpWithTypo = run(["--help", "--nope"]);
    assert.equal(helpWithTypo.status, 1, helpWithTypo.stderr);
    assert.match(helpWithTypo.stderr, /unknown flag: --nope/);
    const shortHelpWithTypo = run(["-h", "--nope"]);
    assert.equal(shortHelpWithTypo.status, 1, shortHelpWithTypo.stderr);
    assert.match(shortHelpWithTypo.stderr, /unknown flag: --nope/);
    // `--json` wins over the refused help path, so the refusal is the
    // machine-readable envelope rather than text.
    const jsonHelpWithTypo = run(["--json", "--help", "--nope"]);
    assert.equal(jsonHelpWithTypo.status, 1, jsonHelpWithTypo.stderr);
    assert.equal(jsonHelpWithTypo.stdout, "");
    assert.equal(failureOf(jsonHelpWithTypo.stderr).error.code, "UNKNOWN_FLAG");

    // `--typo show <id>` swallows `show` as the flag's value, so the command is
    // the id; the flag is still undeclared and must be refused.
    const swallowed = run(["--typo", "show", dashedId]);
    assert.equal(swallowed.status, 1, swallowed.stderr);
    assert.match(swallowed.stderr, /unknown flag: --typo/);
  } finally {
    cleanup();
  }
});

test("develop --preview drops an excluded field without a placeholder", () => {
  try {
    const env = { ...modelEnv, LATENT_MODEL_SEND_PRIVATE: "true" };
    const captured = runEnv(env, ["capture", "a sketch of a cheap pH meter"]);
    const id = dataOf<{ id: string }>(captured.stdout, "capture").id;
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
    const parsed = dataOf<{
      user: string;
      fields: Array<{ name: string; included: boolean }>;
    }>(preview.stdout, "develop");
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
    const id = dataOf<{ id: string }>(captured.stdout, "capture").id;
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
    const id = dataOf<{ id: string }>(captured.stdout, "capture").id;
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
    const id = dataOf<{ id: string }>(captured.stdout, "capture").id;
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
    const fragmentId = dataOf<{ id: string }>(captured.stdout, "capture").id;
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
    const fragmentId = dataOf<{ id: string }>(captured.stdout, "capture").id;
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
    const fragmentId = dataOf<{ id: string }>(captured.stdout, "capture").id;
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
    const fragmentId = dataOf<{ id: string }>(captured.stdout, "capture").id;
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
