import test, { after } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import {
  ResurfacingSilentEditError,
  assertNoSilentResurfacingEdits,
  createApplication,
  resurfacingIdeaState,
  resurfacingStableId,
} from "../../../packages/core/src/index.js";
import type { Idea, Principal, ResurfacingEvalReport } from "../../../packages/core/src/index.js";
import { Store } from "../../../packages/store/src/index.js";
import { TemplateReconstructor } from "../../../packages/adapters/src/index.js";
import { igem } from "../../../packages/vertical-igem/src/index.js";

/**
 * `#712`: the weekly-digest acceptance harness end to end. The synthetic owner
 * history is seeded into a real store, the real `latent digest` ranks it, the
 * `#714` event APIs record what was shown and decided, and `latent eval
 * resurfacing` replays that log. The no-silent-edit guard runs over the idea
 * snapshots before the digest and after the decisions.
 */
const root = fileURLToPath(new URL("../../..", import.meta.url));
const cli = join(root, "apps/cli/src/index.ts");
const NOW = "2026-12-22T07:00:00.000Z";
const WINDOW = "2026-W52";
const NEXT_NOW = "2027-01-05T07:00:00.000Z";
const NEXT_WINDOW = "2027-W01";
const EIGHT_DAYS_AGO = "2026-12-14T00:00:00.000Z";

const dir = mkdtempSync(join(tmpdir(), "latent-resurfacing-eval-"));
let counter = 0;

after(() => {
  rmSync(dir, { recursive: true, force: true });
});

function dbPath(): string {
  counter += 1;
  return join(dir, `fixture-${counter}.sqlite`);
}

function idea(id: string, title: string): Idea {
  return {
    id,
    version: 1,
    title,
    one_liner: "A fixture idea for the weekly digest.",
    status: "viable",
    hypotheses: [
      {
        id: "hyp_1",
        variant: "conservative",
        statement: "Use a characterised whole-cell reporter.",
        confidence: 0.4,
        confidence_basis: "B",
      },
    ],
    assumptions: [
      { id: "asm_1", statement: "readout", status: "confirmed", risk: "high" },
    ],
    claims: [],
    open_questions: [
      { id: "q_1", question: "Which chassis?", expected_information_gain: 0.5 },
      { id: "q_2", question: "Which readout?", expected_information_gain: 0.4 },
    ],
    created_at: EIGHT_DAYS_AGO,
    updated_at: EIGHT_DAYS_AGO,
    // `#158`: a viable row carries the record that promoted it. The digest
    // reads the status, not the record, so one fixed record is enough here.
    promotion: {
      actor: { kind: "human", id: "fixture" },
      at: EIGHT_DAYS_AGO,
      gate_ids: ["gate_resurfacing_fixture"],
      mode: "gates",
    },
  };
}

function seed(db: string, ids: string[]): void {
  const store = new Store(db);
  try {
    for (const id of ids) store.putIdea(idea(id, `resurfacing fixture ${id}`), "local");
  } finally {
    store.close();
  }
}

function run(
  args: string[],
  env: Record<string, string> = {},
  db = dbPath(),
): { status: number | null; stdout: string; stderr: string } {
  const merged: Record<string, string | undefined> = {
    ...process.env,
    LATENT_DB_PATH: db,
  };
  delete merged.LATENT_DIGEST_FREQUENCY;
  for (const [key, value] of Object.entries(env)) merged[key] = value;
  return spawnSync(process.execPath, ["--import", "tsx", cli, ...args], {
    cwd: root,
    env: merged,
    encoding: "utf8",
  });
}

function digestIds(stdout: string): string[] {
  const envelope = JSON.parse(stdout) as {
    ok: boolean;
    command: string;
    data: { items: Array<{ idea_id: string }> };
  };
  assert.equal(envelope.ok, true);
  assert.equal(envelope.command, "digest");
  return envelope.data.items.map((item) => item.idea_id);
}

function evalData(stdout: string): ResurfacingEvalReport {
  const envelope = JSON.parse(stdout) as {
    ok: boolean;
    command: string;
    data: ResurfacingEvalReport;
  };
  assert.equal(envelope.ok, true, `expected a success envelope: ${stdout}`);
  assert.equal(envelope.command, "eval resurfacing");
  return envelope.data;
}

const HUMAN: Principal = {
  id: "analyst_weekly_digest",
  kind: "human",
  ownerId: "local",
};

function makeApp(store: Store) {
  return createApplication({
    store,
    reconstructor: new TemplateReconstructor(),
    vertical: igem,
    principal: HUMAN,
  });
}

function recordShown(db: string, ideaIds: string[], window = WINDOW): void {
  const store = new Store(db);
  try {
    const app = makeApp(store);
    for (const ideaId of ideaIds) app.recordResurfacingShown(ideaId, window);
  } finally {
    store.close();
  }
}

function decisionsFor(db: string, ideaId: string): Array<{ data?: unknown }> {
  const store = new Store(db);
  try {
    return store
      .listEvents("local", ideaId)
      .filter((event) => event.type === "resurface.accepted" || event.type === "resurface.ignored");
  } finally {
    store.close();
  }
}

function ideaStates(db: string): ReturnType<typeof resurfacingIdeaState>[] {
  const store = new Store(db);
  try {
    return store.listIdeas("local").map(resurfacingIdeaState);
  } finally {
    store.close();
  }
}

interface ResurfaceData {
  event_id: string;
  type: string;
  stable_id: string;
  idea_id: string;
  digest_window: string;
}

function resurfaceData(stdout: string): ResurfaceData {
  const envelope = JSON.parse(stdout) as {
    ok: boolean;
    command: string;
    data: ResurfaceData;
  };
  assert.equal(envelope.ok, true, `expected a success envelope: ${stdout}`);
  assert.equal(envelope.command, "resurface");
  return envelope.data;
}

function failureOf(stderr: string): {
  ok: boolean;
  command: string;
  error: { code: string; message: string };
} {
  return JSON.parse(stderr) as {
    ok: boolean;
    command: string;
    error: { code: string; message: string };
  };
}

test("real digest + real #714 events report known per-owner counts and sample", () => {
  const db = dbPath();
  seed(db, ["idea_digestalpha", "idea_digestbeta"]);

  const beforeStore = new Store(db);
  const before = beforeStore
    .listIdeas("local")
    .map(resurfacingIdeaState);
  beforeStore.close();

  const digest = run(["digest", "--json"], { LATENT_NOW: NOW }, db);
  assert.equal(digest.status, 0, digest.stderr);
  const shownIds = digestIds(digest.stdout);
  assert.deepEqual(shownIds, ["idea_digestalpha", "idea_digestbeta"]);

  const store = new Store(db);
  try {
    const app = makeApp(store);
    // The CLI reads the owner's whole event log, not a query filtered by type.
    // An ordinary audit row must not become an "unknown" user in the report.
    store.appendEvent(
      "fragment.captured",
      "frg_ordinary",
      "local",
      { kind: "text" },
      NOW,
    );
    assert.ok(
      store.listEvents("local").some((event) => event.type === "fragment.captured"),
    );

    // The real digest, not this test, is the writer for these shown events.
    const shownEvents = store
      .listEvents("local")
      .filter((event) => event.type === "resurface.shown");
    assert.equal(shownEvents.length, shownIds.length);
    assert.deepEqual(
      shownEvents.map((event) => event.subject).sort(),
      [...shownIds].sort(),
    );
    for (const event of shownEvents) {
      const data = event.data as Record<string, unknown>;
      assert.equal(data["owner_id"], "local");
      assert.equal(data["idea_id"], event.subject);
      assert.equal(data["digest_window"], WINDOW);
      assert.equal(
        data["stable_id"],
        resurfacingStableId("local", WINDOW, event.subject),
      );
      assert.equal(data["principal_id"], "local");
      assert.equal(data["principal_kind"], "human");
    }

    app.recordResurfacingDecision(shownIds[0]!, "accepted", WINDOW);
    app.recordResurfacingDecision(shownIds[1]!, "ignored", WINDOW);
    const after = store
      .listIdeas("local")
      .map(resurfacingIdeaState);

    // The digest is a ranking and a telemetry write; it may not edit an idea.
    assertNoSilentResurfacingEdits(before, after);
  } finally {
    store.close();
  }

  const result = run(["eval", "resurfacing", "--json"], { LATENT_NOW: NOW }, db);
  assert.equal(result.status, 0, result.stderr);
  const report = evalData(result.stdout);
  assert.equal(report.generated_at, NOW);
  assert.equal(report.digest_window, WINDOW);
  assert.equal(report.active_users, 1);
  assert.equal(report.shown, 2);
  assert.equal(report.accepted, 1);
  assert.equal(report.ignored, 1);
  assert.equal(report.accept_rate, 0.5);
  assert.equal(report.sample_size, 2);
  assert.deepEqual(report.users, [
    {
      owner_id: "local",
      digest_window: WINDOW,
      shown: 2,
      accepted: 1,
      ignored: 1,
      accept_rate: 0.5,
      sample_size: 2,
      active: true,
    },
  ]);
});

test("the human report discloses the sample and prints zero acceptance", () => {
  const db = dbPath();
  seed(db, ["idea_digestzero"]);
  const digest = run(["digest", "--json"], { LATENT_NOW: NOW }, db);
  assert.equal(digest.status, 0, digest.stderr);
  assert.deepEqual(digestIds(digest.stdout), ["idea_digestzero"]);

  const json = run(["eval", "resurfacing", "--json"], { LATENT_NOW: NOW }, db);
  assert.equal(json.status, 0, json.stderr);
  const report = evalData(json.stdout);
  assert.equal(report.accepted, 0);
  assert.equal(report.accept_rate, 0);
  assert.equal(report.sample_size, 1);
  assert.equal(report.users[0]?.accepted, 0);
  assert.equal(report.users[0]?.sample_size, 1);

  const text = run(["eval", "resurfacing"], { LATENT_NOW: NOW }, db);
  assert.equal(text.status, 0, text.stderr);
  assert.match(text.stdout, /resurfacing for 2026-W52/);
  assert.match(text.stdout, /local: shown 1, accepted 0, ignored 0, sample 1/);
  assert.match(text.stdout, /0\.0% of shown/);
});

test("human digest records the same showings as --json", () => {
  const db = dbPath();
  seed(db, ["idea_digesthuman"]);
  const digest = run(["digest"], { LATENT_NOW: NOW }, db);
  assert.equal(digest.status, 0, digest.stderr);
  assert.match(digest.stdout, /idea_digesthuman/);

  const result = run(["eval", "resurfacing", "--json"], { LATENT_NOW: NOW }, db);
  assert.equal(result.status, 0, result.stderr);
  const report = evalData(result.stdout);
  assert.equal(report.shown, 1);
  assert.equal(report.active_users, 1);
});

test("rerunning digest in one week is idempotent and a new week records a new showing", () => {
  const db = dbPath();
  seed(db, ["idea_digestweekly"]);
  for (let runIndex = 0; runIndex < 2; runIndex += 1) {
    const digest = run(["digest", "--json"], { LATENT_NOW: NOW }, db);
    assert.equal(digest.status, 0, digest.stderr);
  }
  const sameWeek = run(["eval", "resurfacing", "--json"], {
    LATENT_NOW: NOW,
  }, db);
  assert.equal(sameWeek.status, 0, sameWeek.stderr);
  assert.equal(evalData(sameWeek.stdout).shown, 1);

  const nextDigest = run(["digest", "--json"], { LATENT_NOW: NEXT_NOW }, db);
  assert.equal(nextDigest.status, 0, nextDigest.stderr);
  const nextWeek = run(["eval", "resurfacing", "--json"], {
    LATENT_NOW: NEXT_NOW,
  }, db);
  assert.equal(nextWeek.status, 0, nextWeek.stderr);
  const report = evalData(nextWeek.stdout);
  assert.equal(report.digest_window, NEXT_WINDOW);
  assert.equal(report.shown, 1);

  const store = new Store(db);
  try {
    const shown = store
      .listEvents("local")
      .filter((event) => event.type === "resurface.shown");
    assert.equal(shown.length, 2, "one showing per ISO week");
    assert.deepEqual(
      [
        ...new Set(
          shown.map(
            (event) => (event.data as { digest_window: string }).digest_window,
          ),
        ),
      ].sort(),
      [NEXT_WINDOW, WINDOW].sort(),
    );
  } finally {
    store.close();
  }
});

test("digest writes no showing when frequency is off or the pool is empty", () => {
  const offDb = dbPath();
  seed(offDb, ["idea_digestoff"]);
  const off = run(
    ["digest", "--json"],
    { LATENT_NOW: NOW, LATENT_DIGEST_FREQUENCY: "off" },
    offDb,
  );
  assert.equal(off.status, 0, off.stderr);
  assert.deepEqual(digestIds(off.stdout), []);

  const emptyDb = dbPath();
  const empty = run(["digest", "--json"], { LATENT_NOW: NOW }, emptyDb);
  assert.equal(empty.status, 0, empty.stderr);
  assert.deepEqual(digestIds(empty.stdout), []);

  for (const db of [offDb, emptyDb]) {
    const store = new Store(db);
    try {
      assert.equal(
        store
          .listEvents("local")
          .filter((event) => event.type === "resurface.shown").length,
        0,
      );
    } finally {
      store.close();
    }
  }
});

test("the no-silent-edit guard throws when a digest mutates an idea", () => {
  const db = dbPath();
  seed(db, ["idea_digestalpha"]);
  const store = new Store(db);
  try {
    const before = store.listIdeas("local").map(resurfacingIdeaState);
    const target = store.getIdea("idea_digestalpha", "local");
    assert.ok(target);

    // A buggy digest that changes the idea's status while surfacing it. A
    // non-viable row may not carry a promotion, so the status move clears it.
    const { promotion: _promotion, ...unpromoted } = target;
    store.putIdea({ ...unpromoted, status: "killed" }, "local");
    const after = store.listIdeas("local").map(resurfacingIdeaState);

    assert.throws(
      () => assertNoSilentResurfacingEdits(before, after),
      (error: unknown) =>
        error instanceof ResurfacingSilentEditError &&
        error.idea_ids[0] === "idea_digestalpha",
    );
  } finally {
    store.close();
  }
});

test("eval resurfacing refuses an unparseable LATENT_NOW", () => {
  const db = dbPath();
  const result = run(["eval", "resurfacing", "--json"], { LATENT_NOW: "not-a-time" }, db);
  assert.equal(result.status, 1);
  assert.equal(result.stdout, "");
  const failure = failureOf(result.stderr);
  assert.equal(failure.ok, false);
  assert.equal(failure.command, "eval resurfacing");
  assert.equal(failure.error.code, "USAGE");
  assert.match(failure.error.message, /LATENT_NOW/);
});

test("latent resurface accept defaults to the LATENT_NOW week and the report counts it", () => {
  const db = dbPath();
  const ideaId = "idea_resurfaceaccept";
  seed(db, [ideaId]);

  const digest = run(["digest", "--json"], { LATENT_NOW: NOW }, db);
  assert.equal(digest.status, 0, digest.stderr);
  assert.deepEqual(digestIds(digest.stdout), [ideaId]);
  recordShown(db, [ideaId]);
  const before = ideaStates(db);

  const accepted = run(
    ["resurface", "accept", ideaId, "--json"],
    { LATENT_NOW: NOW },
    db,
  );
  assert.equal(accepted.status, 0, accepted.stderr);
  assert.equal(accepted.stderr, "");
  const data = resurfaceData(accepted.stdout);
  assert.match(data.event_id, /^evt_/);
  assert.equal(data.type, "resurface.accepted");
  assert.equal(data.stable_id, resurfacingStableId("local", WINDOW, ideaId));
  assert.equal(data.idea_id, ideaId);
  assert.equal(data.digest_window, WINDOW);

  const decisions = decisionsFor(db, ideaId);
  assert.equal(decisions.length, 1);
  const payload = decisions[0]?.data as
    | { principal_id?: string; principal_kind?: string }
    | undefined;
  assert.equal(payload?.principal_id, "local");
  assert.equal(payload?.principal_kind, "human");
  assert.deepEqual(ideaStates(db), before, "a resurfacing decision must not edit the idea");

  const result = run(["eval", "resurfacing", "--json"], { LATENT_NOW: NOW }, db);
  assert.equal(result.status, 0, result.stderr);
  const report = evalData(result.stdout);
  assert.equal(report.accepted, 1);
  assert.equal(report.accept_rate, 1);
  assert.equal(report.sample_size, 1);
});

test("latent resurface ignore prints one human line and reports no acceptance", () => {
  const db = dbPath();
  const ideaId = "idea_resurfaceignore";
  seed(db, [ideaId]);
  recordShown(db, [ideaId]);

  const ignored = run(
    ["resurface", "ignore", ideaId, "--window", WINDOW],
    { LATENT_NOW: NOW },
    db,
  );
  assert.equal(ignored.status, 0, ignored.stderr);
  assert.equal(ignored.stderr, "");
  const lines = ignored.stdout.trimEnd().split("\n");
  assert.equal(lines.length, 1);
  assert.match(lines[0] ?? "", /ignored/);
  assert.match(lines[0] ?? "", new RegExp(WINDOW));

  const result = run(["eval", "resurfacing", "--json"], { LATENT_NOW: NOW }, db);
  assert.equal(result.status, 0, result.stderr);
  const report = evalData(result.stdout);
  assert.equal(report.accepted, 0);
  assert.equal(report.ignored, 1);
  assert.equal(report.accept_rate, 0);
  assert.equal(report.sample_size, 1);
});

test("a conflicting decision refuses without an extra event and another week is independent", () => {
  const db = dbPath();
  const ideaId = "idea_resurfaceconflict";
  seed(db, [ideaId]);
  recordShown(db, [ideaId]);

  const accepted = run(
    ["resurface", "accept", ideaId, "--window", WINDOW, "--json"],
    { LATENT_NOW: NOW },
    db,
  );
  assert.equal(accepted.status, 0, accepted.stderr);
  assert.equal(decisionsFor(db, ideaId).length, 1);

  const conflicting = run(
    ["resurface", "ignore", ideaId, "--window", WINDOW, "--json"],
    { LATENT_NOW: NOW },
    db,
  );
  assert.equal(conflicting.status, 1);
  assert.equal(conflicting.stdout, "");
  const failure = failureOf(conflicting.stderr);
  assert.equal(failure.ok, false);
  assert.equal(failure.command, "resurface");
  assert.equal(failure.error.code, "RESURFACE_ALREADY_DECIDED");
  assert.equal(decisionsFor(db, ideaId).length, 1, "the refused decision must append no event");

  const otherWeek = run(
    ["resurface", "ignore", ideaId, "--window", "2026-W53", "--json"],
    { LATENT_NOW: NOW },
    db,
  );
  assert.equal(otherWeek.status, 0, otherWeek.stderr);
  const otherData = resurfaceData(otherWeek.stdout);
  assert.equal(otherData.type, "resurface.ignored");
  assert.equal(otherData.digest_window, "2026-W53");
  assert.equal(decisionsFor(db, ideaId).length, 2);

  const result = run(["eval", "resurfacing", "--json"], { LATENT_NOW: NOW }, db);
  assert.equal(result.status, 0, result.stderr);
  const report = evalData(result.stdout);
  assert.equal(report.accepted, 1);
  assert.equal(report.ignored, 0);
  assert.equal(report.sample_size, 1);
});

test("latent resurface maps its refusals to CLI codes without writing a decision", () => {
  const db = dbPath();
  const ideaId = "idea_resurfacerefusal";
  seed(db, [ideaId]);

  const unknown = run(
    ["resurface", "accept", "idea_missing0000", "--window", WINDOW, "--json"],
    { LATENT_NOW: NOW },
    db,
  );
  // The CLI has one NOT_FOUND mapping (exit 2) in every command and in
  // docs/api.md; #764's card says exit 1, but this must not invent a
  // per-command exception to that contract.
  assert.equal(unknown.status, 2, "NOT_FOUND uses the existing CLI exit-2 mapping");
  assert.equal(unknown.stdout, "");
  const unknownFailure = failureOf(unknown.stderr);
  assert.equal(unknownFailure.command, "resurface");
  assert.equal(unknownFailure.error.code, "NOT_FOUND");

  const invalidWindow = run(
    ["resurface", "accept", ideaId, "--window", "   ", "--json"],
    { LATENT_NOW: NOW },
    db,
  );
  assert.equal(invalidWindow.status, 1);
  assert.equal(invalidWindow.stdout, "");
  const windowFailure = failureOf(invalidWindow.stderr);
  assert.equal(windowFailure.command, "resurface");
  assert.equal(windowFailure.error.code, "INVALID_DIGEST_WINDOW");

  const badNow = run(
    ["resurface", "accept", ideaId, "--json"],
    { LATENT_NOW: "not-a-time" },
    db,
  );
  assert.equal(badNow.status, 1);
  assert.equal(badNow.stdout, "");
  const nowFailure = failureOf(badNow.stderr);
  assert.equal(nowFailure.command, "resurface");
  assert.equal(nowFailure.error.code, "USAGE");
  assert.match(nowFailure.error.message, /LATENT_NOW/);

  assert.equal(decisionsFor(db, ideaId).length, 0);
});

test("help lists latent resurface", () => {
  const help = run(["help"]);
  assert.equal(help.status, 0, help.stderr);
  assert.match(
    help.stdout,
    /latent resurface <accept\|ignore> <idea-id> \[--window YYYY-Www\] \[--json\]/,
  );
});
