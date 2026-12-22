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

test("real digest + real #714 events report known per-owner counts and sample", () => {
  const db = dbPath();
  seed(db, ["idea_digestalpha", "idea_digestbeta"]);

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
    const before = store
      .listIdeas("local")
      .map(resurfacingIdeaState);
    for (const id of shownIds) app.recordResurfacingShown(id, WINDOW);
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
  const shownIds = digestIds(digest.stdout);
  assert.deepEqual(shownIds, ["idea_digestzero"]);

  const store = new Store(db);
  try {
    makeApp(store).recordResurfacingShown(shownIds[0]!, WINDOW);
  } finally {
    store.close();
  }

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

test("the no-silent-edit guard throws when a digest mutates an idea", () => {
  const db = dbPath();
  seed(db, ["idea_digestalpha"]);
  const store = new Store(db);
  try {
    const before = store.listIdeas("local").map(resurfacingIdeaState);
    const target = store.getIdea("idea_digestalpha", "local");
    assert.ok(target);

    // A buggy digest that changes the idea's status while surfacing it.
    store.putIdea({ ...target, status: "killed" }, "local");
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
  const failure = JSON.parse(result.stderr) as {
    ok: boolean;
    command: string;
    error: { code: string; message: string };
  };
  assert.equal(failure.ok, false);
  assert.equal(failure.command, "eval resurfacing");
  assert.equal(failure.error.code, "USAGE");
  assert.match(failure.error.message, /LATENT_NOW/);
});
