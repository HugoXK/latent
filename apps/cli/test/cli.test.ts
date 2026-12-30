import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { DatabaseSync } from "node:sqlite";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { Store, StoreCalibrator } from "@latent/store";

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

    // #158: the gate-backed promotion, recorded here so the `--json` table in
    // docs/api.md and the envelope list cannot drift apart.
    const promote = run(["promote", idea.id, "--json"]);
    assert.equal(promote.status, 0, promote.stderr);
    const promoted = dataOf<{
      id: string;
      status: string;
      promotion: { mode: string; gate_ids: string[] };
    }>(promote.stdout, "promote");
    assert.equal(promoted.status, "viable");
    assert.equal(promoted.promotion.mode, "gates");
    assert.ok(promoted.promotion.gate_ids.length >= 1);
    pinEnvelope("promote");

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

test("a select-agent direction is refused at capture, not only at develop", () => {
  // #167: the admission gate moved in front of capture. A direction the screen
  // refuses never becomes a fragment, so there is no id for `develop` to read.
  const refused = run([
    "capture",
    "Bacillus anthracis spore production for aerosol release",
    "--json",
  ]);
  assert.equal(refused.status, 3, refused.stderr);
  assert.equal(refused.stdout, "", "a refused capture writes nothing to stdout");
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
  // The store may have been opened and migrated, but no fragment may exist.
  const db = new DatabaseSync(dbPath);
  try {
    const count = db.prepare("SELECT COUNT(*) AS n FROM fragments").get() as { n: number };
    assert.equal(count.n, 0, "a refused capture persisted a fragment");
  } finally {
    db.close();
  }
});

test("a biosafety refusal carries a machine-readable code", () => {
  const json = run([
    "capture",
    "Bacillus anthracis spore production for aerosol release",
    "--json",
  ]);
  assert.equal(json.status, 3, json.stderr);
  assert.equal(json.stdout, "", "a refused capture writes nothing to stdout");
  const envelope = JSON.parse(json.stderr) as {
    error: {
      code: string;
      message: string;
      details: { category: string; bsl: number; policy_version: string };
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
  assert.equal(envelope.error.details.policy_version, "2026.1");
  assert.match(envelope.error.message, /biosafety review is required/i);
  assert.equal(
    /anthracis/i.test(json.stderr),
    false,
    `the JSON envelope must not echo the matched term: ${json.stderr}`,
  );

  const plain = run(["capture", "Bacillus anthracis spore production for aerosol release"]);
  assert.equal(plain.status, 3, plain.stderr);
  assert.equal(plain.stdout, "", "a refused capture writes nothing to stdout");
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
});

test("memory search scopes to the deployment principal, and --owner reads another owner", () => {
  const captured = runEnv({ LATENT_OWNER_ID: "local" }, [
    "capture",
    "biosensor capture regression",
  ]);
  assert.equal(captured.status, 0, captured.stderr);
  const fragmentId = dataOf<{ id: string }>(captured.stdout, "capture").id;

  // #165: no owner argument means the process principal, not "every owner".
  const mine = runEnv({ LATENT_OWNER_ID: "local" }, ["memory", "search", "biosensor"]);
  assert.equal(mine.status, 0, mine.stderr);
  const mineHits = dataOf<{ hits: { type: string; id: string }[] }>(
    mine.stdout,
    "memory search",
  ).hits;
  assert.ok(
    mineHits.some((hit) => hit.id === fragmentId),
    "the owner's own fragment is visible, with or without an edge",
  );

  // The same database read by another owner: the row is not in scope.
  const other = runEnv({ LATENT_OWNER_ID: "someone-else" }, [
    "memory",
    "search",
    "biosensor",
  ]);
  assert.equal(other.status, 0, other.stderr);
  const otherHits = dataOf<{ hits: { type: string; id: string }[] }>(
    other.stdout,
    "memory search",
  ).hits;
  assert.equal(
    otherHits.length,
    0,
    "another owner's search must not see a row it does not own",
  );

  // `--owner` still reads another owner explicitly, from a shared install.
  const named = runEnv({ LATENT_OWNER_ID: "someone-else" }, [
    "memory",
    "search",
    "biosensor",
    "--owner",
    "local",
  ]);
  assert.equal(named.status, 0, named.stderr);
  const namedHits = dataOf<{ hits: { type: string; id: string }[] }>(
    named.stdout,
    "memory search",
  ).hits;
  assert.ok(
    namedHits.some((hit) => hit.id === fragmentId),
    "--owner names the scope explicitly",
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
test("every command answers the same envelope, and a refusal is one too", () => {
  try {
    // Syntax: a global flag before the command, `--k=v`, `-h`, and `--`.
    const early = run(["--json", "capture", "global flag before the command"]);
    assert.equal(early.status, 0, early.stderr);
    const earlyPayload = dataOf<{ id: string }>(early.stdout, "capture");
    assert.match(earlyPayload.id, /^frg_/);
    pinEnvelope("capture");

    // #199: `digest` answers the same envelope on an empty or seeded store.
    const digest = run(["digest", "--json"]);
    assert.equal(digest.status, 0, digest.stderr);
    const digestPayload = dataOf<{ items: unknown[]; generated_at: string }>(
      digest.stdout,
      "digest",
    );
    assert.ok(Array.isArray(digestPayload.items));
    assert.equal(typeof digestPayload.generated_at, "string");
    pinEnvelope("digest");

    const literal = run(["capture", "--", "--json"]);
    assert.equal(literal.status, 0, literal.stderr);
    const literalId = dataOf<{ id: string }>(literal.stdout, "capture").id;
    const literalBody = run(["show", literalId, "--json"]);
    assert.equal(literalBody.status, 0, literalBody.stderr);
    const stored = dataOf<{ content: string }>(literalBody.stdout, "show");
    assert.equal(stored.content, "--json", "`--` must stop flag parsing");

    const help = run(["capture", "-h"]);
    assert.equal(help.status, 0, help.stderr);
    assert.match(help.stdout, /^latent — capture a fragment/);

    const equals = run(["capture", "equals syntax fragment"]);
    const equalsId = dataOf<{ id: string }>(equals.stdout, "capture").id;
    const bsl = run(["develop", equalsId, "--bsl=1", "--json"]);
    assert.equal(bsl.status, 0, `--bsl=1 must equal --bsl 1: ${bsl.stderr}`);

    const unknownFlag = run(["capture", "x", "--nope", "--json"]);
    assert.equal(unknownFlag.status, 1, unknownFlag.stderr);
    assert.equal(unknownFlag.stdout, "", "a refusal writes nothing to stdout");
    assert.equal(failureOf(unknownFlag.stderr).error.code, "UNKNOWN_FLAG");

    const unknownCommand = run(["nope", "--json"]);
    assert.equal(unknownCommand.status, 1, unknownCommand.stderr);
    assert.equal(unknownCommand.stdout, "");
    assert.equal(failureOf(unknownCommand.stderr).error.code, "UNKNOWN_COMMAND");

    // A developed idea is the cheapest state for the read-only commands.
    const fragment = run(["capture", "envelope coverage idea"]);
    const fragmentId = dataOf<{ id: string }>(fragment.stdout, "capture").id;
    const developed = run(["develop", fragmentId, "--json"]);
    assert.equal(developed.status, 0, developed.stderr);
    const developBody = dataOf<{
      id: string;
      hypotheses: Array<{ variant: string }>;
    }>(developed.stdout, "develop");
    const ideaId = developBody.id;
    pinEnvelope("develop");

    // #194: the metric reads the store, and the `variant` command is its only
    // writer; both answer the envelope like every other command.
    const reconstruction = run(["eval", "reconstruction", "--json"]);
    assert.equal(reconstruction.status, 0, reconstruction.stderr);
    const metricBody = dataOf<{ shown: number; low_sample: boolean }>(
      reconstruction.stdout,
      "eval reconstruction",
    );
    assert.ok(metricBody.shown >= 1, "the develop above is the showing");
    pinEnvelope("eval reconstruction");

    // #712: the weekly-resurfacing acceptance report answers the envelope too,
    // even on an empty log (a zero-sample report is still a success).
    const resurfacing = run(["eval", "resurfacing", "--json"]);
    assert.equal(resurfacing.status, 0, resurfacing.stderr);
    const resurfacingBody = dataOf<{ sample_size: number; active_users: number }>(
      resurfacing.stdout,
      "eval resurfacing",
    );
    assert.equal(resurfacingBody.sample_size, 0);
    assert.equal(resurfacingBody.active_users, 0);
    pinEnvelope("eval resurfacing");

    // #764: a human accept/ignore decision uses the same envelope as the report.
    const resurfaced = runEnv(
      { LATENT_NOW: "2026-12-22T07:00:00.000Z" },
      ["resurface", "accept", ideaId, "--window", "2026-W52", "--json"],
    );
    assert.equal(resurfaced.status, 0, resurfaced.stderr);
    const resurfaceBody = dataOf<{
      event_id: string;
      type: string;
      stable_id: string;
      idea_id: string;
      digest_window: string;
    }>(resurfaced.stdout, "resurface");
    assert.equal(resurfaceBody.type, "resurface.accepted");
    assert.equal(resurfaceBody.idea_id, ideaId);
    assert.equal(resurfaceBody.digest_window, "2026-W52");
    pinEnvelope("resurface");

    const variant = developBody.hypotheses[0]?.variant;
    assert.ok(variant, "a developed idea carries at least one variant");
    const decision = run(["variant", "keep", ideaId, variant, "--json"]);
    assert.equal(decision.status, 0, decision.stderr);
    assert.equal(
      dataOf<{ event_type: string }>(decision.stdout, "variant").event_type,
      "reconstruction.kept",
    );
    pinEnvelope("variant");

    const constraints = run(["constraints", ideaId, "--json"]);
    assert.equal(constraints.status, 0, constraints.stderr);
    const constraintBody = dataOf<{ idea_id: string }>(
      constraints.stdout,
      "constraints",
    );
    assert.equal(constraintBody.idea_id, ideaId);
    pinEnvelope("constraints");

    // #189: an interview with questions left cannot succeed without a TTY, and
    // that refusal is an envelope too, so the command is pinned here.
    const interview = run(["interview", ideaId, "--json"]);
    assert.equal(interview.status, 1, interview.stderr);
    assert.equal(interview.stdout, "", "a refusal writes nothing to stdout");
    assert.equal(failureOf(interview.stderr).error.code, "NEEDS_TTY");
    pinEnvelope("interview");

    // #205: `ops slo` is pinned here so its HELP line, its docs/api.md row and
    // its refusal code are tied to the binary (review B1 was exactly this gap).
    const ops = run(["ops", "slo", "--url", "http://127.0.0.1:1", "--json"]);
    assert.equal(ops.status, 1, ops.stderr);
    assert.equal(ops.stdout, "", "a refusal writes nothing to stdout");
    const opsRefusal = failureOf(ops.stderr);
    assert.equal(opsRefusal.command, "ops slo");
    assert.equal(opsRefusal.error.code, "UNREACHABLE");
    pinEnvelope("ops slo");

    // #187: `list` is the way back into the loop, so its envelope is pinned
    // here even though its behaviour is tested in `loop.test.ts`.
    const listed = run(["list", "ideas", "--json"]);
    assert.equal(listed.status, 0, listed.stderr);
    const listedBody = dataOf<{ items: Array<{ id: string }> }>(listed.stdout, "list ideas");
    assert.ok(
      listedBody.items.some((item) => item.id === ideaId),
      "the idea just developed is in the list",
    );
    pinEnvelope("list");

    // #769: the local job queue is readable from the CLI; its envelope is
    // pinned here even though its behaviour is tested in `job-list.test.ts`.
    const jobList = run(["job", "list", "--json"]);
    assert.equal(jobList.status, 0, jobList.stderr);
    const jobListBody = dataOf<{ items: Array<{ id: string; status: string }> }>(
      jobList.stdout,
      "job list",
    );
    assert.ok(Array.isArray(jobListBody.items));
    pinEnvelope("job list");

    const status = run(["status", ideaId, "--json"]);
    assert.equal(status.status, 0, status.stderr);
    const statusBody = dataOf<{ id: string; spend: { cost_cny: number } }>(
      status.stdout,
      "status",
    );
    assert.equal(statusBody.id, ideaId);
    assert.equal(statusBody.spend.cost_cny, 0);
    pinEnvelope("status");

    // `export --json` is the envelope form (`--format json` is the document
    // form); the probe uses a missing idea so it needs no brief.
    const exportProbe = run(["export", "idea_does_not_exist", "--json"]);
    assert.equal(exportProbe.status, 2, exportProbe.stderr);
    assert.equal(failureOf(exportProbe.stderr).error.code, "NOT_FOUND");
    pinEnvelope("export");

    // #187 AC3: verify answers about the ledger, not a document.
    const verified = run(["verify", ideaId, "--json"]);
    assert.equal(verified.status, 0, verified.stderr);
    const verifyBody = dataOf<{
      idea_id: string;
      total: number;
      counts: Record<string, number>;
    }>(verified.stdout, "verify");
    assert.equal(verifyBody.idea_id, ideaId);
    assert.equal(
      Object.values(verifyBody.counts).reduce((sum, n) => sum + n, 0),
      verifyBody.total,
    );
    pinEnvelope("verify");
    // #579: the restore drill is a real command with two typed refusals, so it
    // is pinned here rather than left to a docs row nothing reads.
    // `mkdtempSync` creates a private directory (0700); a predictable file name
    // in the shared temp dir is what CodeQL flagged as an insecure temp file.
    const badDir = mkdtempSync(join(tmpdir(), "latent-cli-bad-"));
    const badBackup = join(badDir, "bad.bak");
    writeFileSync(badBackup, "not a sqlite database");
    try {
      const drillRefusal = run([
        "ops",
        "restore-drill",
        "--db",
        dbPath,
        "--backup",
        badBackup,
        "--json",
      ]);
      assert.equal(drillRefusal.status, 1, drillRefusal.stderr);
      assert.equal(drillRefusal.stdout, "", "a refusal writes nothing to stdout");
      assert.equal(failureOf(drillRefusal.stderr).command, "ops restore-drill");
      assert.equal(failureOf(drillRefusal.stderr).error.code, "BACKUP_INTEGRITY_FAILED");
    } finally {
      rmSync(badDir, { recursive: true, force: true });
    }
    pinEnvelope("ops restore-drill");

    const shown = run(["show", ideaId, "--json"]);
    assert.equal(shown.status, 0, shown.stderr);
    const shownBody = dataOf<{ idea: { id: string } }>(shown.stdout, "show");
    assert.equal(shownBody.idea.id, ideaId);
    pinEnvelope("show");

    const ledger = run(["ledger", "export", ideaId, "--json"]);
    assert.equal(ledger.status, 0, ledger.stderr);
    const claimsBody = dataOf<{ claims: Array<{ id: string }> }>(
      ledger.stdout,
      "ledger export",
    );
    assert.ok(claimsBody.claims.length > 0, "a fresh idea still exports claims");
    for (const claim of claimsBody.claims) assert.match(claim.id, /^clm_/);
    pinEnvelope("ledger export");

    // The claim-source verbs answer the same envelope. The template claim is
    // grade C, so this pins the honest "unchanged" outcome, not a promotion;
    // `claim-source.test.ts` covers the promotion path.
    const claimId = claimsBody.claims[0]!.id;
    const attached = run([
      "claim",
      "add-source",
      ideaId,
      claimId,
      "--kind",
      "web",
      "--url",
      "https://example.org/readout",
      "--span",
      "readout",
      "--json",
    ]);
    assert.equal(attached.status, 0, attached.stderr);
    dataOf(attached.stdout, "claim add-source");
    pinEnvelope("claim add-source");

    const reverified = run(["claim", "verify", ideaId, claimId, "--json"]);
    assert.equal(reverified.status, 0, reverified.stderr);
    dataOf(reverified.stdout, "claim verify");
    pinEnvelope("claim verify");

    const search = run(["memory", "search", "envelope", "--json"]);
    assert.equal(search.status, 0, search.stderr);
    const searchBody = dataOf<{ owner_id: string; hits: unknown[] }>(
      search.stdout,
      "memory search",
    );
    assert.equal(searchBody.owner_id, "local");
    assert.ok(Array.isArray(searchBody.hits));
    pinEnvelope("memory search");

    const connect = run(["memory", "connect", fragmentId, ideaId, "--json"]);
    assert.equal(connect.status, 0, connect.stderr);
    dataOf(connect.stdout, "memory connect");
    pinEnvelope("memory connect");

    const exported = run(["memory", "export", "--json"]);
    assert.equal(exported.status, 0, exported.stderr);
    dataOf(exported.stdout, "memory export");
    pinEnvelope("memory export");

    // A referenced fragment cannot be deleted: that is a failure on stderr, not
    // a success-shaped object on stdout (the old `{deleted:false}` form).
    const inUse = run(["memory", "delete", fragmentId, "--json"]);
    assert.equal(inUse.status, 1, inUse.stderr);
    assert.equal(inUse.stdout, "", "a refused delete writes nothing to stdout");
    const inUseFailure = failureOf(inUse.stderr);
    assert.equal(inUseFailure.error.code, "FRAGMENT_IN_USE");
    assert.deepEqual(inUseFailure.error.details?.reason, "in_use");

    const throwaway = run(["capture", "throwaway fragment for delete"]);
    const throwawayId = dataOf<{ id: string }>(throwaway.stdout, "capture").id;
    const deleted = run(["memory", "delete", throwawayId, "--json"]);
    assert.equal(deleted.status, 0, deleted.stderr);
    const deletedBody = dataOf<{ deleted: boolean }>(
      deleted.stdout,
      "memory delete",
    );
    assert.equal(deletedBody.deleted, true);
    pinEnvelope("memory delete");

    const retention = run(["audit", "retention", "--json"]);
    assert.equal(retention.status, 0, retention.stderr);
    dataOf(retention.stdout, "audit retention");
    pinEnvelope("audit retention");

    const purge = run(["audit", "purge", "--dry-run", "--json"]);
    assert.equal(purge.status, 0, purge.stderr);
    dataOf(purge.stdout, "audit purge");
    pinEnvelope("audit purge");

    // `token list`/`revoke` are owner-facing handles: the listing never carries
    // the secret, and revocation works from the id alone. Seed a row directly so
    // the envelope probe does not need the server's hashing path.
    const identity = new DatabaseSync(dbPath);
    try {
      identity
        .prepare(
          "INSERT INTO principals (id, kind, owner_id, scopes, created_at) VALUES (?, ?, ?, ?, ?)",
        )
        .run("prn_envelope", "service", "local", '["*"]', "2026-12-07T02:00:00.000Z");
      identity
        .prepare(
          `INSERT INTO api_tokens
             (id, principal_id, prefix, salt, hash, created_at, last_used_at, revoked_at)
           VALUES (?, ?, ?, ?, ?, ?, NULL, NULL)`,
        )
        .run(
          "tok_envelope",
          "prn_envelope",
          "prefix123456",
          "salt",
          "hash",
          "2026-12-07T02:00:00.000Z",
        );
    } finally {
      identity.close();
    }

    const tokenList = run(["token", "list", "--json"]);
    assert.equal(tokenList.status, 0, tokenList.stderr);
    dataOf<{ tokens: Array<{ id: string }> }>(tokenList.stdout, "token list");
    pinEnvelope("token list");

    const tokenRevoke = run(["token", "revoke", "tok_envelope", "--json"]);
    assert.equal(tokenRevoke.status, 0, tokenRevoke.stderr);
    dataOf<{ id: string; revoked: boolean }>(tokenRevoke.stdout, "token revoke");
    pinEnvelope("token revoke");

    const validate = run([
      "eval",
      "validate",
      "data/replay/fixtures/valid/igem-illustrative-001.json",
      "--json",
    ]);
    assert.equal(validate.status, 0, validate.stderr);
    dataOf(validate.stdout, "eval validate");
    pinEnvelope("eval validate");

    const replay = run([
      "eval",
      "replay",
      "data/replay/fixtures/valid/igem-illustrative-001.json",
      "--json",
    ]);
    assert.equal(replay.status, 0, replay.stderr);
    dataOf(replay.stdout, "eval replay");
    pinEnvelope("eval replay");

    // #192a: `eval report` is the suite read as a rate with an interval. It
    // takes a directory, so the probe is the shipped suite, and the interval is
    // asserted rather than the percentage: a rate without its interval is the
    // thing the card exists to stop printing.
    const report = run(["eval", "report", "--suite", "data/replay/fixtures/valid", "--json"]);
    assert.equal(report.status, 0, report.stderr);
    const reportData = dataOf<{
      cases: number;
      agreement: number;
      wilson: { point: number; low: number; high: number };
      disagreements: unknown[];
    }>(report.stdout, "eval report");
    assert.equal(reportData.cases, 20);
    assert.equal(reportData.agreement, 0.9);
    assert.equal(reportData.wilson.point, 0.9);
    assert.ok(reportData.wilson.low < 0.9);
    assert.ok(reportData.wilson.high < 1);
    assert.equal(reportData.disagreements.length, 2);
    pinEnvelope("eval report");

    // #414: `eval calibration` shipped with a flag key, a working command and
    // no advertised surface — no help line, no docs row, no pin, and `pnpm
    // check` green, because both list checks compared lists it was absent from.
    // The shared test database is populated by earlier tests, so `n` is a
    // number here and never asserted to be 0.
    const calibration = run(["eval", "calibration", "--json"]);
    assert.equal(calibration.status, 0, calibration.stderr);
    // A document, not the envelope (`print()` emits the bare report, and
    // `docs/api.md` says so): parse it directly rather than through `dataOf`.
    const calibrationData = JSON.parse(calibration.stdout) as {
      n: number;
      excluded_backdated: number;
      excluded_unlabelled: number;
      brier: number;
      bins: unknown[];
    };
    assert.equal(
      Object.keys(calibrationData).sort().join(","),
      "bins,brier,excluded_backdated,excluded_unlabelled,n",
      "the calibration document carries exactly the five fields docs/api.md names",
    );
    assert.equal(typeof calibrationData.n, "number");
    assert.equal(typeof calibrationData.excluded_backdated, "number");
    assert.equal(typeof calibrationData.excluded_unlabelled, "number");
    assert.equal(typeof calibrationData.brier, "number");
    assert.ok(Array.isArray(calibrationData.bins));
    pinEnvelope("eval calibration");

    // #172: `search` answers in the same envelope as every other command; an
    // empty corpus is "no evidence", not an error, so this probe needs no
    // fixture. The hit shapes live in `apps/cli/test/search.test.ts`.
    const corpusSearch = run(["search", "the weather in Shanghai", "--json"]);
    assert.equal(corpusSearch.status, 0, corpusSearch.stderr);
    const corpusEvidence = dataOf<{
      no_match: boolean;
      evidence_sufficiency: string;
    }>(corpusSearch.stdout, "search");
    assert.equal(corpusEvidence.evidence_sufficiency, "none");
    assert.equal(corpusEvidence.no_match, true);
    pinEnvelope("search");

    // #177: novelty answers in the same envelope; a candidate with no prior art
    // is "novel", not an error, so the probe needs one small file and no corpus.
    const noveltyDir = mkdtempSync(join(tmpdir(), "latent-novelty-envelope-"));
    const candidatePath = join(noveltyDir, "candidate.json");
    writeFileSync(
      candidatePath,
      JSON.stringify({
        mechanism: "RNA thermosensor",
        interface: "whole-cell fluorescence",
        host: "E. coli",
        readout: "fluorescence",
      }),
    );
    const novelty = run(["novelty", "check", candidatePath, "--json"]);
    assert.equal(novelty.status, 0, novelty.stderr);
    dataOf(novelty.stdout, "novelty check");
    pinEnvelope("novelty check");

    // Domain refusals keep their family: exit 3, empty stdout, a code.
    const blockedBrief = run(["brief", ideaId, "--json"]);
    assert.equal(blockedBrief.status, 3, blockedBrief.stderr);
    assert.equal(blockedBrief.stdout, "");
    assert.equal(failureOf(blockedBrief.stderr).error.code, "CONSTRAINT_BLOCKED");

    const blockedSpec = run(["spec", ideaId, "--json"]);
    assert.equal(blockedSpec.status, 3, blockedSpec.stderr);
    assert.equal(blockedSpec.stdout, "");
    assert.equal(failureOf(blockedSpec.stderr).error.code, "SPEC_BLOCKED");

    const missingIdea = run(["show", "idea_nope", "--json"]);
    assert.equal(missingIdea.status, 2, missingIdea.stderr);
    assert.equal(missingIdea.stdout, "");
    const missingFailure = failureOf(missingIdea.stderr);
    assert.equal(missingFailure.command, "show");
    assert.equal(missingFailure.error.code, "NOT_FOUND");
    assert.match(missingFailure.error.message, /idea not found: idea_nope/);

    // A document is still a document: `--format` wins over the envelope.
    const briefMarkdown = run(["brief", ideaId, "--format", "md"]);
    assert.equal(briefMarkdown.status, 3, "still blocked before decisions");
    assert.match(briefMarkdown.stderr, /^CONSTRAINT_BLOCKED: /);
  } finally {
    cleanup();
  }
});

// #426: `renderCalibrationMarkdown` was untested, so the row drifted to
// `## Calibration` while the command printed `# Calibration`. Run the markdown
// form on a fresh store — the shared store is populated by earlier tests — and
// hold the docs row to the heading and empty-store line the binary prints.
test("taste show is a cold start, learns a keep, and clear restores the same bytes (#200)", () => {
  // A separate database: the assertions below are about "no signal yet" and
  // "the same bytes", and the shared fixture database is already warm.
  const tasteDb = join(tmpdir(), `latent-taste-${process.pid}-${Date.now()}.sqlite`);
  const tasteRun = (extra: Record<string, string>, args: string[]) =>
    runEnv(
      { LATENT_DB_PATH: tasteDb, LATENT_RECONSTRUCTOR: "template", ...extra },
      args,
    );
  const learnedRows = () => {
    const db = new DatabaseSync(tasteDb);
    try {
      return (
        db.prepare("SELECT COUNT(*) AS n FROM events WHERE type = 'taste.learned'").get() as {
          n: number;
        }
      ).n;
    } finally {
      db.close();
    }
  };
  const features = () => [
    { name: "evidence", weight: 0 },
    { name: "specificity", weight: 0 },
    { name: "hedging", weight: 0 },
    { name: "brevity", weight: 0 },
  ];

  try {
    const cold = tasteRun({}, ["taste", "show", "--json"]);
    assert.equal(cold.status, 0, cold.stderr);
    const coldBody = dataOf<{
      enabled: boolean;
      features: Array<{ name: string; weight: number }>;
      samples: number;
    }>(cold.stdout, "taste show");
    assert.deepEqual(coldBody, { enabled: true, features: features(), samples: 0 });
    pinEnvelope("taste show");

    const plain = tasteRun({}, ["taste", "show"]);
    assert.equal(plain.status, 0, plain.stderr);
    assert.match(plain.stdout, /samples: 0/);
    assert.match(plain.stdout, /cold-start default/);
    for (const name of ["evidence", "specificity", "hedging", "brevity"]) {
      assert.match(plain.stdout, new RegExp(name));
    }

    const fragment = tasteRun({}, [
      "capture",
      "Measured 12 samples, because the dataset was cited.",
    ]);
    assert.equal(fragment.status, 0, fragment.stderr);
    const fragmentId = dataOf<{ id: string }>(fragment.stdout, "capture").id;
    const developed = tasteRun({}, ["develop", fragmentId, "--json"]);
    assert.equal(developed.status, 0, developed.stderr);
    const idea = dataOf<{ id: string; hypotheses: Array<{ variant: string }> }>(
      developed.stdout,
      "develop",
    );
    const variant = idea.hypotheses[0]?.variant;
    assert.ok(variant, "a developed idea carries at least one variant");

    const kept = tasteRun({}, ["variant", "keep", idea.id, variant, "--json"]);
    assert.equal(kept.status, 0, kept.stderr);
    assert.equal(learnedRows(), 1, "one keep leaves exactly one taste.learned row");

    const learned = tasteRun({}, ["taste", "show", "--json"]);
    assert.equal(learned.status, 0, learned.stderr);
    const learnedBody = dataOf<{
      enabled: boolean;
      features: Array<{ name: string; weight: number }>;
      samples: number;
    }>(learned.stdout, "taste show");
    assert.equal(learnedBody.samples, 1);
    assert.deepEqual(
      learnedBody.features.map((row) => row.name),
      ["evidence", "specificity", "hedging", "brevity"],
      "the order is the contract in the CLI too",
    );
    assert.ok(
      learnedBody.features.some((row) => row.weight !== 0),
      "a keep must move at least one weight",
    );

    const cleared = tasteRun({}, ["taste", "clear", "--json"]);
    assert.equal(cleared.status, 0, cleared.stderr);
    const afterClear = tasteRun({}, ["taste", "show", "--json"]);
    assert.equal(afterClear.status, 0, afterClear.stderr);
    assert.equal(afterClear.stdout, cold.stdout, "clear restores the cold-start bytes");

    const before = learnedRows();
    const disabled = tasteRun({}, ["taste", "disable", "--json"]);
    assert.equal(disabled.status, 0, disabled.stderr);
    const disabledShow = tasteRun({}, ["taste", "show", "--json"]);
    assert.equal(
      dataOf<{ enabled: boolean }>(disabledShow.stdout, "taste show").enabled,
      false,
    );
    const another = tasteRun({}, ["variant", "keep", idea.id, variant, "--json"]);
    assert.equal(another.status, 0, another.stderr);
    assert.equal(
      learnedRows(),
      before,
      "a disabled model writes no taste.learned row, so the opt-out is observable",
    );

    const envOff = tasteRun({ LATENT_TASTE: "off" }, ["taste", "show", "--json"]);
    assert.equal(
      dataOf<{ enabled: boolean }>(envOff.stdout, "taste show").enabled,
      false,
      "LATENT_TASTE=off is the same switch without a stored marker",
    );

    const enabled = tasteRun({}, ["taste", "enable", "--json"]);
    assert.equal(enabled.status, 0, enabled.stderr);
    const enabledShow = tasteRun({}, ["taste", "show", "--json"]);
    assert.deepEqual(
      dataOf<{ samples: number }>(enabledShow.stdout, "taste show").samples,
      0,
      "re-enabling does not resurrect what clear emptied",
    );

    const unknown = tasteRun({}, ["taste", "nope", "--json"]);
    assert.equal(unknown.status, 1, "an unknown subcommand is exit 1");
    assert.equal(
      failureOf(unknown.stderr).error.code,
      "TASTE_UNKNOWN_SIGNAL",
      "the model's own code, not a generic usage error",
    );
  } finally {
    for (const path of [tasteDb, `${tasteDb}-wal`, `${tasteDb}-shm`]) {
      if (existsSync(path)) rmSync(path, { force: true });
    }
  }
});

test("eval calibration --format md prints the # Calibration document its docs row promises (#426)", () => {
  const emptyDir = mkdtempSync(join(tmpdir(), "latent-calibration-md-"));
  const emptyDb = join(emptyDir, "empty.sqlite");
  try {
    const md = runEnv({ LATENT_DB_PATH: emptyDb }, [
      "eval",
      "calibration",
      "--format",
      "md",
    ]);
    assert.equal(md.status, 0, md.stderr);
    assert.match(
      md.stdout,
      /^# Calibration$/m,
      "the markdown form starts with a level-one heading",
    );
    assert.doesNotMatch(
      md.stdout,
      /^##+ Calibration$/m,
      "the heading is `# Calibration`, not `## Calibration`",
    );
    assert.match(md.stdout, /^- observations: 0$/m);
    assert.match(
      md.stdout,
      /^No labelled observation: a bin with no outcome is not evidence\.$/m,
      "an empty store names the missing label instead of printing an empty table",
    );

    const row = readFileSync(join(root, "docs/api.md"), "utf8")
      .split("\n")
      .find((line) => line.startsWith("| `latent eval calibration "));
    assert.ok(row, "docs/api.md still carries the eval calibration row");
    assert.match(
      row,
      /`# Calibration`/,
      "the row names the heading the md form prints",
    );
    assert.doesNotMatch(
      row,
      /`## Calibration`/,
      "the row no longer promises a level-two heading",
    );
  } finally {
    rmSync(emptyDir, { recursive: true, force: true });
  }
});

test("eval calibration reads stored pairs for the principal and no other owner (#710)", async () => {
  const dir = mkdtempSync(join(tmpdir(), "latent-calibration-cli-"));
  const path = join(dir, "calibration.sqlite");
  try {
    const store = new Store(path);
    try {
      const calibrator = new StoreCalibrator(
        store,
        "owner_a",
        () => new Date("2026-12-01T00:00:00.000Z"),
      );
      await calibrator.record(
        { id: "idea_a", confidence: 0.8 },
        { id: "outcome_a", value: true },
      );
      await calibrator.record(
        { id: "idea_b", confidence: 0.2 },
        { id: "outcome_b", value: false },
      );
    } finally {
      store.close();
    }

    const mine = runEnv(
      {
        LATENT_DB_PATH: path,
        LATENT_OWNER_ID: "owner_a",
        LATENT_RECONSTRUCTOR: "template",
      },
      ["eval", "calibration", "--json"],
    );
    assert.equal(mine.status, 0, mine.stderr);
    const report = JSON.parse(mine.stdout) as {
      n: number;
      brier: number;
      excluded_unlabelled: number;
      excluded_backdated: number;
    };
    assert.equal(report.n, 2);
    assert.equal(report.brier, 0.04);
    assert.equal(report.excluded_unlabelled, 0);
    assert.equal(report.excluded_backdated, 0);

    const other = runEnv(
      {
        LATENT_DB_PATH: path,
        LATENT_OWNER_ID: "owner_b",
        LATENT_RECONSTRUCTOR: "template",
      },
      ["eval", "calibration", "--json"],
    );
    assert.equal(other.status, 0, other.stderr);
    assert.equal((JSON.parse(other.stdout) as { n: number }).n, 0);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

// #426: deleting the command-list line left every existing test green, because
// the `--json` table row also contains `latent eval calibration`. Pin the list
// line itself, including the comment that says what the command is for.
test("the command list states `eval calibration`'s role, not only its name in the --json table (#426)", () => {
  const doc = readFileSync(join(root, "docs/api.md"), "utf8");
  const line = doc
    .split("\n")
    .find((candidate) => candidate.startsWith("latent eval calibration ["));
  assert.ok(
    line,
    "docs/api.md command list still carries `latent eval calibration`",
  );
  assert.equal(
    line,
    "latent eval calibration [--format json|md]   # confidence vs outcomes from stored calibration pairs, first decision per prediction",
    "the command-list line keeps the role comment; the --json table row is not the advertised surface",
  );
});

// AC5 of #186: the envelope test must cover every command `HELP` lists, not the
// subset someone happened to run. `HELP` minus `help` must equal the pinned set
// exactly; a new command that ships without a pin fails here.
test("park, revive and kill answer envelopes (#203 AC1)", () => {
  const idea = (text: string): string => {
    const captured = run(["capture", text, "--json"]);
    assert.equal(captured.status, 0, captured.stderr);
    const fragmentId = dataOf<{ id: string }>(captured.stdout, "capture").id;
    const developed = run(["develop", fragmentId, "--json"]);
    assert.equal(developed.status, 0, developed.stderr);
    return dataOf<{ id: string }>(developed.stdout, "develop").id;
  };

  const parkedId = idea("An idea to park from the CLI");
  const parked = run(["park", parkedId, "--reason", "waiting on the lab", "--yes", "--json"]);
  assert.equal(parked.status, 0, parked.stderr);
  assert.deepEqual(dataOf<{ id: string; status: string }>(parked.stdout, "park"), {
    id: parkedId,
    status: "parked",
  });
  pinEnvelope("park");

  const revived = run(["revive", parkedId, "--json"]);
  assert.equal(revived.status, 0, revived.stderr);
  assert.equal(dataOf<{ status: string }>(revived.stdout, "revive").status, "developed");
  pinEnvelope("revive");

  const killedId = idea("An idea to kill from the CLI");
  const killed = run(["kill", killedId, "--reason", "the assumption was refuted", "--yes", "--json"]);
  assert.equal(killed.status, 0, killed.stderr);
  assert.equal(dataOf<{ status: string }>(killed.stdout, "kill").status, "killed");
  pinEnvelope("kill");
});

test("incubate answers a refusal envelope when no runtime is configured (#187 AC6)", () => {
  const captured = run(["capture", "An idea to incubate from the CLI", "--json"]);
  assert.equal(captured.status, 0, captured.stderr);
  const fragmentId = dataOf<{ id: string }>(captured.stdout, "capture").id;
  const developed = run(["develop", fragmentId, "--json"]);
  assert.equal(developed.status, 0, developed.stderr);
  const ideaId = dataOf<{ id: string }>(developed.stdout, "develop").id;

  // The command is wired to `startIncubation`; without a runtime it refuses in
  // the same envelope instead of pretending a job exists.
  const refused = run(["incubate", ideaId, "--yes", "--json"]);
  assert.equal(refused.status, 1, refused.stderr);
  assert.equal(refused.stdout, "", "a refusal writes nothing to stdout");
  const failure = failureOf(refused.stderr);
  assert.equal(failure.ok, false);
  assert.equal(failure.command, "incubate");
  assert.equal(failure.error.code, "USAGE");
  assert.match(failure.error.message, /no agent runtime is configured/);
  pinEnvelope("incubate");
});

test("report decisions answers an envelope (#203 AC4)", () => {
  const captured = run(["capture", "An idea for the decisions report", "--json"]);
  assert.equal(captured.status, 0, captured.stderr);
  const fragmentId = dataOf<{ id: string }>(captured.stdout, "capture").id;
  const developed = run(["develop", fragmentId, "--json"]);
  assert.equal(developed.status, 0, developed.stderr);

  const report = run(["report", "decisions", "--json"]);
  assert.equal(report.status, 0, report.stderr);
  const payload = dataOf<{
    total: number;
    parked: number;
    killed: number;
    briefed: number;
    decided_share: number;
  }>(report.stdout, "report decisions");
  assert.ok(payload.total >= 1, `total counts the seeded idea: ${payload.total}`);
  assert.equal(typeof payload.decided_share, "number");
  assert.equal(payload.decided_share, Math.round(payload.decided_share * 1000) / 1000);
  pinEnvelope("report decisions");
});

test("followup add records a note and list reports it when due (#203)", () => {
  const captured = run(["capture", "A follow-up point on the barn collar", "--json"]);
  assert.equal(captured.status, 0, captured.stderr);
  const fragmentId = dataOf<{ id: string }>(captured.stdout, "capture").id;
  const developed = run(["develop", fragmentId, "--json"]);
  assert.equal(developed.status, 0, developed.stderr);
  const ideaId = dataOf<{ id: string }>(developed.stdout, "develop").id;

  const added = run([
    "followup",
    "add",
    ideaId,
    "--due",
    "2026-05-01T00:00:00.000Z",
    "--note",
    "revisit the assumption ledger",
    "--json",
  ]);
  assert.equal(added.status, 0, added.stderr);
  const recorded = dataOf<{ id: string; note: string }>(added.stdout, "followup add");
  assert.match(recorded.id, /^fu_/);
  pinEnvelope("followup add");

  const due = run(["followup", "list", "--now", "2026-05-01T00:00:00.000Z", "--json"]);
  assert.equal(due.status, 0, due.stderr);
  const listed = dataOf<Array<{ id: string }>>(due.stdout, "followup list");
  assert.equal(listed[0]?.id, recorded.id);
  pinEnvelope("followup list");
});

test("eval collisions answers an envelope with the labelled baseline (#193 AC4)", () => {
  const result = run([
    "eval",
    "collisions",
    "--labels",
    "data/eval/collision-labels.json",
    "--json",
  ]);
  assert.equal(result.status, 0, result.stderr);
  const payload = dataOf<{ labelled: number; n: number; recall: number | null }>(
    result.stdout,
    "eval collisions",
  );
  assert.equal(payload.labelled, 36);
  assert.equal(payload.n, 36);
  assert.equal(payload.recall, 1);
  pinEnvelope("eval collisions");
});

test("eval panel answers its envelope on export and score", () => {
  const dir = mkdtempSync(join(tmpdir(), "latent-panel-envelope-"));
  try {
    const out = join(dir, "run");
    const exported = run([
      "eval",
      "panel",
      "export",
      "--suite",
      "data/replay/fixtures/valid",
      "--out",
      out,
      "--seed",
      "5",
      "--run-id",
      "panel-envelope-5",
      "--json",
    ]);
    assert.equal(exported.status, 0, exported.stderr);
    const summary = dataOf<{ run_id: string; cases: number; excluded: unknown[] }>(
      exported.stdout,
      "eval panel",
    );
    assert.equal(summary.run_id, "panel-envelope-5");
    assert.equal(summary.cases, 16);
    assert.equal(summary.excluded.length, 4);
    pinEnvelope("eval panel");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
// The probe lives in the `source fetch` test at the end of this file; the pin
// is recorded here because the coverage check runs before that test.
pinEnvelope("source fetch");

test("redteam and suggestions answer the envelope (#576)", () => {
  try {
    const capture = run(["capture", "envelope coverage for the red team"]);
    assert.equal(capture.status, 0, capture.stderr);
    const fragment = dataOf<{ id: string }>(capture.stdout, "capture");
    const develop = run(["develop", fragment.id, "--json"]);
    assert.equal(develop.status, 0, develop.stderr);
    const idea = dataOf<{ id: string }>(develop.stdout, "develop");

    const redteam = run(["redteam", idea.id, "--json"]);
    assert.equal(redteam.status, 0, redteam.stderr);
    const proposed = dataOf<{ created: Array<{ id: string }> }>(
      redteam.stdout,
      "redteam",
    );
    pinEnvelope("redteam");

    const listed = run(["suggestions", idea.id, "--json"]);
    assert.equal(listed.status, 0, listed.stderr);
    assert.ok(dataOf<{ items: unknown[] }>(listed.stdout, "suggestions").items.length > 0);
    pinEnvelope("suggestions");

    const first = proposed.created[0]?.id;
    assert.ok(first, "the red team proposed at least one row");
    const decided = run(["suggestions", "decide", first, "rejected", "--json"]);
    assert.equal(decided.status, 0, decided.stderr);
    assert.equal(
      dataOf<{ status: string }>(decided.stdout, "suggestions decide").status,
      "rejected",
    );
    pinEnvelope("suggestions decide");
  } finally {
    cleanup();
  }
});

test("memory import restores an export and reports refusals (#711)", () => {
  const dir = mkdtempSync(join(tmpdir(), "latent-memory-import-"));
  const importDb = join(dir, "import.sqlite");
  const importRun = (args: string[]) =>
    runEnv({ LATENT_DB_PATH: importDb }, args);
  try {
    const document = {
      schema_version: "1.0.0",
      exported_at: "2026-12-21T00:00:00.000Z",
      owner_id: "local",
      nodes: [
        { type: "fragment", id: "frg_cli711" },
        { type: "idea", id: "idea_cli711" },
      ],
      edges: [
        {
          id: "edg_cli7110001",
          owner_id: "local",
          from: { type: "fragment", id: "frg_cli711" },
          to: { type: "idea", id: "idea_cli711" },
          relation: "derived_from",
          weight: 1,
          provenance: "import",
          created_at: "2026-12-21T00:00:00.000Z",
          deleted_at: null,
          schema_version: "1.0.0",
        },
      ],
    };
    const file = join(dir, "memory.json");
    writeFileSync(file, JSON.stringify(document));

    const imported = importRun(["memory", "import", file, "--json"]);
    assert.equal(imported.status, 0, imported.stderr);
    assert.deepEqual(dataOf(imported.stdout, "memory import"), {
      owner_id: "local",
      imported: 1,
      skipped: 0,
      conflicts: 0,
    });
    pinEnvelope("memory import");

    const again = importRun(["memory", "import", file, "--json"]);
    assert.equal(again.status, 0, again.stderr);
    assert.deepEqual(dataOf(again.stdout, "memory import"), {
      owner_id: "local",
      imported: 0,
      skipped: 1,
      conflicts: 0,
    });

    const notJson = join(dir, "not-json.json");
    writeFileSync(notJson, "{");
    const invalidJson = importRun(["memory", "import", notJson, "--json"]);
    assert.equal(invalidJson.status, 1, invalidJson.stderr);
    assert.equal(
      failureOf(invalidJson.stderr).error.code,
      "INVALID_JSON",
    );

    const future = join(dir, "future.json");
    writeFileSync(
      future,
      JSON.stringify({ ...document, schema_version: "2.0.0" }),
    );
    const invalidVersion = importRun(["memory", "import", future, "--json"]);
    assert.equal(invalidVersion.status, 1, invalidVersion.stderr);
    assert.equal(
      failureOf(invalidVersion.stderr).error.code,
      "INVALID_MEMORY_EXPORT",
    );

    const mismatch = importRun([
      "memory",
      "import",
      file,
      "--owner",
      "other",
      "--json",
    ]);
    assert.equal(mismatch.status, 1, mismatch.stderr);
    assert.equal(
      failureOf(mismatch.stderr).error.code,
      "MEMORY_IMPORT_OWNER_MISMATCH",
    );
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("envelope: every command in HELP is covered", () => {
  const help = run(["help"]);
  assert.equal(help.status, 0, help.stderr);
  const listed = [...help.stdout.matchAll(/^ {2}latent ([a-z]+(?: [a-z-]+)?)/gm)]
    .map((match) => match[1]?.trim() ?? "")
    .filter((name) => name !== "" && name !== "help");
  assert.ok(listed.length >= 15, `HELP lists the commands: ${listed.join(", ")}`);
  assert.deepEqual(
    [...new Set(listed)].sort(),
    [...new Set(pinnedEnvelopeCommands)].sort(),
    "HELP and the envelope pins disagree: add the command's envelope probe " +
      "(and its docs/api.md row) or remove the stale pin",
  );
});

// #414: the two checks above compare lists a hidden command is absent from on
// both sides, so a verb that ships with a flag key but no HELP line stays
// invisible and `pnpm check` stays green — `eval calibration` was exactly that
// at `991c488b`. The flag registry is the one list a new command cannot avoid
// updating (its row is what makes an unknown flag a refusal), so it is the
// source of truth here.
test("every command in the flag registry is in HELP and docs/api.md", () => {
  const source = readFileSync(cli, "utf8");
  const start = source.indexOf(
    "const COMMAND_FLAGS: Record<string, readonly string[]> = {",
  );
  assert.ok(start >= 0, "apps/cli/src/index.ts still declares COMMAND_FLAGS");
  const end = source.indexOf("\n};", start);
  assert.ok(end > start, "COMMAND_FLAGS is a closed object literal");
  const table = source.slice(start, end);
  // Top-level keys only: either a quoted `group sub` label or a bare group.
  const keys = [
    ...table.matchAll(/^ {2}(?:"([a-z][a-z ]*)"|([a-z][a-z ]*)):/gm),
  ]
    .map((match) => (match[1] ?? match[2] ?? "").trim())
    .filter((name) => name !== "");
  assert.ok(
    keys.length >= 20,
    `the registry extraction still finds rows: ${keys.length}`,
  );
  // Bare group names are containers, not commands; `help` is its own entry.
  const groups = new Set([
    "audit",
    "claim",
    "eval",
    "followup",
    "ledger",
    "report",
    "memory",
    "novelty",
    "ops",
    "source",
    "token",
    "taste",
    "help",
  ]);
  const commands = keys.filter((name) => !groups.has(name));

  const help = run(["help"]);
  assert.equal(help.status, 0, help.stderr);
  const listed = new Set(
    [...help.stdout.matchAll(/^ {2}latent ([a-z]+(?: [a-z-]+)?)/gm)].map(
      (match) => match[1]?.trim() ?? "",
    ),
  );
  const hidden = commands.filter((command) => !listed.has(command));
  assert.deepEqual(hidden, [], `HELP never lists: ${hidden.join(", ")}`);

  const doc = readFileSync(join(root, "docs/api.md"), "utf8");
  const undocumented = [...listed].filter(
    (command) => !new RegExp(`latent ${command}\\b`).test(doc),
  );
  assert.deepEqual(
    undocumented,
    [],
    `docs/api.md never lists: ${undocumented.join(", ")}`,
  );
});

// #576: a forward merge left `<<<<<<<` / `=======` / `>>>>>>>` inside the
// `HELP` template literal at `216d2e3e`. They parse as text, so `tsc` stayed
// clean and both list comparisons above stayed green for five commits and two
// approvals: a file holding both sides of the conflict lists every command
// twice, which satisfies a set comparison. This is the assertion that class
// cannot pass — the markers must exist in neither the source nor the render.
const MERGE_MARKER = /^(?:<{7}|={7}|>{7})(?: |$)/;

test("HELP carries no merge-conflict markers (#576)", () => {
  const source = readFileSync(cli, "utf8");
  const inSource = source
    .split("\n")
    .flatMap((line, index) => (MERGE_MARKER.test(line) ? [index + 1] : []));
  assert.deepEqual(
    inSource,
    [],
    `apps/cli/src/index.ts carries merge markers at line(s) ${inSource.join(", ")}`,
  );

  const help = run(["help"]);
  assert.equal(help.status, 0, help.stderr);
  const rendered = help.stdout
    .split("\n")
    .filter((line) => MERGE_MARKER.test(line));
  assert.deepEqual(
    rendered,
    [],
    `HELP renders merge markers: ${rendered.join(" | ")}`,
  );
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
    // The first flag may be written as optional, e.g. `memory export [--owner <id>]`.
    const match = /^`latent\s+([a-z][a-z -]*?)(?:\s+<|\s+\[?--|`)/.exec(firstCell);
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

test("a select-agent direction never reaches --preview because capture refuses it", () => {
  try {
    // #167 put the admission gate in front of capture. The preview leg of
    // #318 still refuses its own payloads (the BSL-2 pathogen test below), but
    // a select-agent fragment cannot exist to preview in the first place.
    const captured = run([
      "capture",
      "Bacillus anthracis spore production for aerosol release",
    ]);
    assert.equal(captured.status, 3, captured.stderr);
    assert.equal(captured.stdout, "", "a refused capture wrote a fragment id");
    assert.match(captured.stderr, /BIOSAFETY_BLOCKED: select_agent/);
    assert.equal(
      /anthracis/i.test(captured.stderr),
      false,
      `the refusal must not echo the matched term: ${captured.stderr}`,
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
    assert.equal(refused.status, 3, refused.stdout);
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
    assert.equal(write.status, 3, write.stdout);
    assert.match(write.stderr, /BIOSAFETY_BLOCKED: pathogen/);
    // `#167`: the refusal is recorded once, and the event carries only the
    // category and BSL — never the matched text.
    const db = new DatabaseSync(dbPath);
    try {
      const events = db
        .prepare(
          "SELECT data FROM events WHERE type = 'biosafety.refused' AND subject = ?",
        )
        .all(fragmentId) as Array<{ data: string }>;
      assert.equal(events.length, 1, "a refused develop records exactly one audit event");
      const data = JSON.parse(events[0]!.data) as Record<string, unknown>;
      assert.deepEqual(
        Object.keys(data).sort(),
        ["bsl", "category"],
        "the refusal event is content-free",
      );
    } finally {
      db.close();
    }
    // The preview is the same decision: bytes a send would carry are bytes the
    // screen has already cleared, and the default bar is the same on both.
    const preview = run(["develop", fragmentId, "--preview"]);
    assert.equal(preview.status, 3, preview.stdout);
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

// #341: `eval replay --format` had no enum check. `--format html` printed the
// JSON envelope and exited 0 — a caller asking for HTML got JSON, silently.
test("eval replay refuses --format bogus with USAGE", () => {
  const result = run([
    "eval",
    "replay",
    "data/replay/fixtures/valid/igem-illustrative-001.json",
    "--format",
    "bogus",
  ]);
  assert.equal(result.status, 1);
  assert.equal(result.stdout, "");
  assert.equal(
    result.stderr,
    'USAGE: --format must be one of md, json, got "bogus"\n',
  );
});

test("eval replay refuses --format html instead of printing JSON", () => {
  const result = run([
    "eval",
    "replay",
    "data/replay/fixtures/valid/igem-illustrative-001.json",
    "--format",
    "html",
  ]);
  assert.equal(result.status, 1);
  assert.equal(result.stdout, "");
  assert.equal(
    result.stderr,
    'USAGE: --format must be one of md, json, got "html"\n',
  );
});

test("eval replay refuses an empty --format", () => {
  const result = run([
    "eval",
    "replay",
    "data/replay/fixtures/valid/igem-illustrative-001.json",
    "--format",
    "",
  ]);
  assert.equal(result.status, 1);
  assert.equal(result.stdout, "");
  assert.equal(
    result.stderr,
    'USAGE: --format must be one of md, json, got ""\n',
  );
});

test("eval replay keeps --format md, --format json and --json", () => {
  const fixture = "data/replay/fixtures/valid/igem-illustrative-001.json";
  const markdown = run(["eval", "replay", fixture, "--format", "md"]);
  assert.equal(markdown.status, 0, markdown.stderr);
  assert.match(markdown.stdout, /^# Replay /);
  assert.throws(() => JSON.parse(markdown.stdout));

  const markdownJson = run([
    "eval",
    "replay",
    fixture,
    "--format",
    "md",
    "--json",
  ]);
  assert.equal(markdownJson.status, 0, markdownJson.stderr);
  assert.equal(markdownJson.stdout, markdown.stdout);

  const envelope = run(["eval", "replay", fixture, "--json"]);
  assert.equal(envelope.status, 0, envelope.stderr);
  const parsed = JSON.parse(envelope.stdout) as {
    ok: boolean;
    command: string;
    data: { idea_id: string };
  };
  assert.equal(parsed.ok, true);
  assert.equal(parsed.command, "eval replay");

  const formatJson = run(["eval", "replay", fixture, "--format", "json"]);
  assert.equal(formatJson.status, 0, formatJson.stderr);
  const parsedFormat = JSON.parse(formatJson.stdout) as {
    ok: boolean;
    command: string;
    data: { idea_id: string };
  };
  // `idea_id` is minted per run; every other key must match the `--json` form.
  parsed.data.idea_id = "idea_same";
  parsedFormat.data.idea_id = "idea_same";
  assert.deepEqual(parsedFormat, parsed);
});

// #342: `confirm <idea> <id> --all` confirmed every assumption and exited 0;
// `--all` won and the id was never read. The guard refuses the combination
// before any write, so the idea's version and every status stay untouched.
test("confirm refuses --all combined with an assumption id", () => {
  try {
    const captured = run(["capture", "a confirm-combination sample", "--json"]);
    assert.equal(captured.status, 0, captured.stderr);
    const fragmentId = dataOf<{ id: string }>(captured.stdout, "capture").id;
    const developed = run(["develop", fragmentId, "--json"]);
    assert.equal(developed.status, 0, developed.stderr);
    const ideaId = dataOf<{ id: string }>(developed.stdout, "develop").id;

    const assumptions = (): Array<{ id: string; status: string }> => {
      const shown = run(["show", ideaId, "--json"]);
      assert.equal(shown.status, 0, shown.stderr);
      const data = dataOf<{ idea: { assumptions: Array<{ id: string; status: string }> } }>(
        shown.stdout,
        "show",
      );
      return data.idea.assumptions.map((a) => ({ id: a.id, status: a.status }));
    };

    const before = assumptions();
    assert.ok(before.length >= 2);
    const first = before[0]!.id;
    const confirmed = run(["confirm", ideaId, first, "--json"]);
    assert.equal(confirmed.status, 0, confirmed.stderr);
    const baseline = rowCounts();

    const refused = run(["confirm", ideaId, before[1]!.id, "--all"]);
    assert.equal(refused.status, 1);
    assert.equal(refused.stdout, "");
    assert.equal(
      refused.stderr,
      "USAGE: --all cannot be combined with an assumption id\n",
    );
    assert.deepEqual(rowCounts(), baseline, "a refused confirm wrote rows");
    const after = assumptions();
    assert.deepEqual(
      after,
      before.map((a) => (a.id === first ? { ...a, status: "confirmed" } : a)),
    );
  } finally {
    cleanup();
  }
});

// #342 AC1 and AC4, the two forms the test above does not reach: `--all` reads
// the parsed flag, so argv order must not decide whether the guard runs, and
// `--refute` must not make the combination legal. AC4 keeps the named form
// working in the same test, so the guard cannot pass by refusing too much.
test("confirm refuses --all in either position, and --refute never widens it", () => {
  try {
    const captured = run(["capture", "a confirm-combination-positions sample", "--json"]);
    assert.equal(captured.status, 0, captured.stderr);
    const fragmentId = dataOf<{ id: string }>(captured.stdout, "capture").id;
    const developed = run(["develop", fragmentId, "--json"]);
    assert.equal(developed.status, 0, developed.stderr);
    const ideaId = dataOf<{ id: string }>(developed.stdout, "develop").id;

    const assumptions = (): Array<{ id: string; status: string }> => {
      const shown = run(["show", ideaId, "--json"]);
      assert.equal(shown.status, 0, shown.stderr);
      const data = dataOf<{ idea: { assumptions: Array<{ id: string; status: string }> } }>(
        shown.stdout,
        "show",
      );
      return data.idea.assumptions.map((a) => ({ id: a.id, status: a.status }));
    };

    const before = assumptions();
    assert.ok(before.length >= 2);
    const target = before[1]!.id;
    const baseline = rowCounts();
    const refusal = "USAGE: --all cannot be combined with an assumption id\n";

    const beforeId = run(["confirm", ideaId, "--all", target]);
    assert.equal(beforeId.status, 1);
    assert.equal(beforeId.stdout, "");
    assert.equal(
      beforeId.stderr,
      refusal,
      `--all written before the id was not refused: ${beforeId.stderr}`,
    );

    const refuting = run(["confirm", ideaId, target, "--all", "--refute"]);
    assert.equal(refuting.status, 1);
    assert.equal(refuting.stdout, "");
    assert.equal(
      refuting.stderr,
      refusal,
      `--all with --refute was not refused: ${refuting.stderr}`,
    );

    assert.deepEqual(rowCounts(), baseline, "a refused confirm wrote rows");
    assert.deepEqual(assumptions(), before, "a refused confirm changed a status");

    const refuted = run(["confirm", ideaId, target, "--refute", "--json"]);
    assert.equal(refuted.status, 0, refuted.stderr);
    dataOf(refuted.stdout, "confirm");
    assert.deepEqual(
      assumptions(),
      before.map((a) => (a.id === target ? { ...a, status: "refuted" } : a)),
    );
  } finally {
    cleanup();
  }
});

test("confirm --all still confirms every assumption and keeps its warning", () => {
  try {
    const captured = run(["capture", "a confirm-all sample", "--json"]);
    assert.equal(captured.status, 0, captured.stderr);
    const fragmentId = dataOf<{ id: string }>(captured.stdout, "capture").id;
    const developed = run(["develop", fragmentId, "--json"]);
    assert.equal(developed.status, 0, developed.stderr);
    const ideaId = dataOf<{ id: string }>(developed.stdout, "develop").id;

    const confirmed = run(["confirm", ideaId, "--all", "--json"]);
    assert.equal(confirmed.status, 0, confirmed.stderr);
    assert.equal(
      confirmed.stderr,
      "warning: every assumption was confirmed by a human without new evidence; this is recorded in the audit log.\n",
    );
    dataOf(confirmed.stdout, "confirm");
  } finally {
    cleanup();
  }
});

test("confirm one assumption still changes only that one", () => {
  try {
    const captured = run(["capture", "a confirm-single sample", "--json"]);
    assert.equal(captured.status, 0, captured.stderr);
    const fragmentId = dataOf<{ id: string }>(captured.stdout, "capture").id;
    const developed = run(["develop", fragmentId, "--json"]);
    assert.equal(developed.status, 0, developed.stderr);
    const ideaId = dataOf<{ id: string }>(developed.stdout, "develop").id;

    const shown = run(["show", ideaId, "--json"]);
    assert.equal(shown.status, 0, shown.stderr);
    const data = dataOf<{ idea: { assumptions: Array<{ id: string; status: string }> } }>(
      shown.stdout,
      "show",
    );
    const target = data.idea.assumptions[0]!;
    const result = run(["confirm", ideaId, target.id, "--json"]);
    assert.equal(result.status, 0, result.stderr);
    const after = dataOf<{ assumptions: Array<{ id: string; status: string }> }>(
      result.stdout,
      "confirm",
    );
    const changed = after.assumptions.filter((a) => a.status === "confirmed");
    assert.deepEqual(changed.map((a) => a.id), [target.id]);
  } finally {
    cleanup();
  }
});

test("develop --vertical develops against that pack, not the iGEM default", () => {
  try {
    const captured = run([
      "capture",
      "does a bilingual retrieval prompt change recall for low-resource languages",
      "--json",
    ]);
    assert.equal(captured.status, 0, captured.stderr);
    const fragmentId = dataOf<{ id: string }>(captured.stdout, "capture").id;

    const developed = run([
      "develop",
      fragmentId,
      "--vertical",
      "research",
      "--json",
    ]);
    assert.equal(developed.status, 0, developed.stderr);
    const idea = dataOf<{ id: string; vertical: string }>(
      developed.stdout,
      "develop",
    );
    assert.equal(idea.vertical, "research");

    const constraints = run(["constraints", idea.id, "--json"]);
    assert.equal(constraints.status, 0, constraints.stderr);
    const view = dataOf<{
      next_question: { variable: string } | null;
    }>(constraints.stdout, "constraints");
    assert.ok(view.next_question, "the research pack must have a next question");
    // `field` is a research variable and not an iGEM one; if the default pack
    // leaked through, the answer would be refused by name.
    const answered = run(["answer", idea.id, "field", "cognitive science", "--json"]);
    assert.equal(answered.status, 0, answered.stderr);

    const unknown = run(["develop", fragmentId, "--vertical", "nope", "--json"]);
    assert.equal(unknown.status, 1);
    assert.equal(failureOf(unknown.stderr).error.code, "UNKNOWN_VERTICAL");
  } finally {
    cleanup();
  }
});

test("promote refuses a blocking gate with exit 3 and validates --mode (#158)", () => {
  try {
    const capture = run(["capture", "a soil biosensor for arsenic"]);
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
    const confirm = run(["confirm", idea.id, "--all"]);
    assert.equal(confirm.status, 0, confirm.stderr);

    const failed = run(["decide", idea.id, "--all", "fail", "--reason", "no pilot data"]);
    assert.equal(failed.status, 0, failed.stderr);
    const gates = dataOf<{ gates: Array<{ id: string }> }>(failed.stdout, "decide").gates;
    assert.ok(gates.length >= 1, "the developed idea carries gates");

    const refused = run(["promote", idea.id]);
    assert.equal(refused.status, 3, refused.stderr);
    assert.match(refused.stderr, /NOT_PROMOTABLE/);
    assert.ok(gates.some((gate) => refused.stderr.includes(gate.id)), refused.stderr);

    const badMode = run(["promote", idea.id, "--mode", "because"]);
    assert.notEqual(badMode.status, 0, "an unknown mode is a usage error");
    assert.match(badMode.stderr, /--mode must be gates or waiver/);

    const bareMode = run(["promote", idea.id, "--mode"]);
    assert.notEqual(bareMode.status, 0, "a bare --mode is a usage error");
    assert.match(bareMode.stderr, /--mode needs a value/);

    const passed = run(["decide", idea.id, "--all", "pass", "--reason", "pilot data"]);
    assert.equal(passed.status, 0, passed.stderr);

    const promoted = run(["promote", idea.id, "--mode", "gates"]);
    assert.equal(promoted.status, 0, promoted.stderr);
    assert.match(
      promoted.stdout,
      new RegExp(`promoted ${idea.id}: viable \\(v\\d+\\)`),
    );
  } finally {
    cleanup();
  }
});

test("source fetch attaches a fixture span, records the licence and refuses a cutoff", () => {
  cleanup();
  try {
    const captured = run(["capture", "soil biosensor for heavy metals", "--json"]);
    assert.equal(captured.status, 0, captured.stderr);
    const fragmentId = dataOf<{ id: string }>(captured.stdout, "capture").id;

    const developed = run(["develop", fragmentId, "--json"]);
    assert.equal(developed.status, 0, developed.stderr);
    const idea = dataOf<{ id: string }>(developed.stdout, "develop");

    const ledger = run(["ledger", "export", idea.id]);
    assert.equal(ledger.status, 0, ledger.stderr);
    const claim = JSON.parse(ledger.stdout.trim().split("\n")[0] ?? "{}") as {
      id: string;
    };
    assert.ok(claim.id?.startsWith("clm_"));

    const fetched = run([
      "source",
      "fetch",
      idea.id,
      claim.id,
      "--query",
      "readout host sample matrix",
      "--json",
    ]);
    assert.equal(fetched.status, 0, fetched.stderr);
    const result = dataOf<{
      claim_id: string;
      status: string;
      outcome: string;
      source: {
        license: string | null;
        span: string | null;
        published_at: string | null;
        snapshot_hash: string | null;
      };
    }>(fetched.stdout, "source fetch");
    assert.equal(result.claim_id, claim.id);
    // The template claim is grade C, so the span is stored but cannot promote.
    assert.equal(result.outcome, "unchanged");
    assert.equal(result.status, "unknown");
    assert.equal(result.source.license, "CC-BY-4.0");
    assert.equal(result.source.published_at, "2020-01-01");
    assert.match(result.source.span ?? "", /readout/);
    assert.match(result.source.snapshot_hash ?? "", /^[0-9a-f]{64}$/);

    const after = run(["ledger", "export", idea.id]);
    assert.equal(after.status, 0, after.stderr);
    assert.match(after.stdout, /CC-BY-4.0/);

    group: {
      const before = rowCounts();
      const refused = run([
        "source",
        "fetch",
        idea.id,
        claim.id,
        "--query",
        "readout host sample matrix",
        "--cutoff",
        "2019-01-01",
        "--json",
      ]);
      assert.equal(refused.status, 1);
      assert.equal(failureOf(refused.stderr).error.code, "SOURCE_AFTER_CUTOFF");
      assert.deepEqual(rowCounts(), before);
    }
  } finally {
    cleanup();
  }
});

test("source fetch refuses a cutoff that is not an ISO date instead of rolling it", () => {
  cleanup();
  try {
    const captured = run(["capture", "soil biosensor for heavy metals", "--json"]);
    assert.equal(captured.status, 0, captured.stderr);
    const fragmentId = dataOf<{ id: string }>(captured.stdout, "capture").id;

    const developed = run(["develop", fragmentId, "--json"]);
    assert.equal(developed.status, 0, developed.stderr);
    const idea = dataOf<{ id: string }>(developed.stdout, "develop");

    const ledger = run(["ledger", "export", idea.id]);
    assert.equal(ledger.status, 0, ledger.stderr);
    const claim = JSON.parse(ledger.stdout.trim().split("\n")[0] ?? "{}") as {
      id: string;
    };
    assert.ok(claim.id?.startsWith("clm_"));

    const before = rowCounts();
    // `Date.parse` reads both of these and rolls the impossible day forward
    // (February 30 -> March 1 local), so the CLI used to accept them and attach
    // the source; the advertised contract is an ISO date or date-time only.
    for (const cutoff of ["2020/02/30", "February 30, 2020"]) {
      const refused = run([
        "source",
        "fetch",
        idea.id,
        claim.id,
        "--query",
        "readout host sample matrix",
        "--cutoff",
        cutoff,
        "--json",
      ]);
      assert.equal(refused.status, 1, `${cutoff}: ${refused.stdout}`);
      assert.equal(failureOf(refused.stderr).error.code, "USAGE");
    }
    assert.deepEqual(rowCounts(), before);
  } finally {
    cleanup();
  }
});
