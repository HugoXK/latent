import test, { after } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { Store } from "../../../packages/store/src/index.js";
import {
  resurfacingDigestWindow,
  resurfacingStableId,
} from "../../../packages/core/src/index.js";
import type { Claim, Idea } from "../../../packages/core/src/index.js";

/**
 * `latent digest` is the CLI surface of the resurfacing ranker (#199).
 *
 * The ranker already shipped in `packages/core/src/resurfacing.ts`; this file
 * pins the contract the card adds: the `{ok, command, data:{items, generated_at}}`
 * envelope, the exact score arithmetic on a seeded pool, the exclusion rules
 * that keep a resolved/nothing-open idea out, the human form, and the frequency
 * switch (`off` empties the list, an unknown value is a named refusal).
 *
 * The pool is seeded into a real store rather than driven through `capture` /
 * `develop`, because the arithmetic needs three fixed inputs: an 8-day-old
 * `updated_at`, exactly two open questions, and one `unsupported` claim.
 */

const root = fileURLToPath(new URL("../../..", import.meta.url));
const cli = join(root, "apps/cli/src/index.ts");

/** Injected clock: the same value must reach `generated_at` and the score. */
const NOW = "2026-12-04T00:00:00.000Z";
const EIGHT_DAYS_AGO = "2026-11-26T00:00:00.000Z";
const HALF_LIFE = Math.pow(0.5, 8 / 14);

const dbDir = mkdtempSync(join(tmpdir(), "latent-digest-"));
const dbPath = join(dbDir, "latent.sqlite");

function idea(overrides: Partial<Idea> & Pick<Idea, "id">): Idea {
  return {
    version: 1,
    title: `digest fixture ${overrides.id}`,
    one_liner: "A fixture idea for the digest command.",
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
    created_at: EIGHT_DAYS_AGO,
    updated_at: EIGHT_DAYS_AGO,
    // `#158`: a viable row carries the record that promoted it. The digest reads
    // the status, not the record, so one fixed record is enough here.
    promotion: {
      actor: { kind: "human", id: "fixture" },
      at: EIGHT_DAYS_AGO,
      gate_ids: ["gate_digest_fixture"],
      mode: "gates",
    },
    ...overrides,
  };
}

function claim(overrides: Partial<Claim> & Pick<Claim, "id" | "status">): Claim {
  return {
    text: "The reporter detects cadmium at 1 ppb in soil extract.",
    confidence: 0.4,
    confidence_basis: "B",
    sources: [],
    ...overrides,
  };
}

const alpha = idea({
  id: "idea_digestalpha",
  title: "soil biosensor",
  open_questions: [
    { id: "q_1", question: "Which chassis?", expected_information_gain: 0.5 },
    { id: "q_2", question: "Which readout?", expected_information_gain: 0.4 },
  ],
});

const beta = idea({
  id: "idea_digestbeta",
  title: "water biosensor",
  claims: ["clm_digestblocking"],
  open_questions: [],
});

const noise = idea({
  id: "idea_digestnoise",
  title: "settled biosensor",
  claims: ["clm_digestverified"],
  open_questions: [],
});

{
  const store = new Store(dbPath);
  try {
    store.putIdea(alpha, "local");
    store.putIdea(beta, "local");
    store.putIdea(noise, "local");
    store.putClaims(beta.id, [
      claim({ id: "clm_digestblocking", status: "unsupported" }),
    ], "local");
    store.putClaims(noise.id, [
      claim({
        id: "clm_digestverified",
        status: "verified",
        sources: [
          {
            kind: "paper",
            url: "https://example.invalid/paper",
            title: "A characterised whole-cell reporter",
            span: "The reporter detects cadmium at 1 ppb in soil extract.",
            snapshot_hash: null,
            accessed_at: NOW,
          },
        ],
      }),
    ], "local");
  } finally {
    store.close();
  }
}

after(() => {
  rmSync(dbDir, { recursive: true, force: true });
});

function run(
  args: string[],
  env: Record<string, string> = {},
  db = dbPath,
): { status: number | null; stdout: string; stderr: string } {
  const merged: Record<string, string | undefined> = {
    ...process.env,
    LATENT_DB_PATH: db,
    LATENT_RECONSTRUCTOR: "template",
    LATENT_NOW: NOW,
  };
  delete merged.LATENT_DIGEST_FREQUENCY;
  for (const [key, value] of Object.entries(env)) merged[key] = value;
  return spawnSync(process.execPath, ["--import", "tsx", cli, ...args], {
    cwd: root,
    env: merged,
    encoding: "utf8",
  });
}

function dataOf(stdout: string, command: string) {
  const envelope = JSON.parse(stdout) as {
    ok: boolean;
    command: string;
    data: {
      items: Array<{
        idea_id: string;
        title: string;
        score: number;
        reason: string;
        evidence: {
          relevance: number;
          recency: number;
          unresolved: number;
          age_days: number;
          unresolved_questions: number;
          unresolved_claims: number;
        };
      }>;
      generated_at: string;
    };
  };
  assert.equal(envelope.ok, true, `expected a success envelope: ${stdout}`);
  assert.equal(envelope.command, command);
  return envelope.data;
}

test("digest --json: envelope, ranking and the exact arithmetic", () => {
  const result = run(["digest", "--json"]);
  assert.equal(result.status, 0, result.stderr);
  const data = dataOf(result.stdout, "digest");

  assert.equal(data.generated_at, NOW, "generated_at comes from LATENT_NOW");

  // The noise idea has nothing unresolved, so the ranker drops it.
  assert.deepEqual(
    data.items.map((item) => item.idea_id),
    ["idea_digestalpha", "idea_digestbeta"],
    "only the two unresolved ideas are ranked, score-descending",
  );

  const [first, second] = data.items;
  assert.ok(first && second, "both seeded ideas are present");

  // AC1: 2 open questions x recency 0.5^(8/14) x relevance 1.
  assert.equal(first.score, 2 * HALF_LIFE);
  assert.deepEqual(Object.keys(first).sort(), [
    "evidence",
    "idea_id",
    "reason",
    "score",
    "title",
  ]);
  assert.equal(first.title, "soil biosensor");
  assert.equal(first.evidence.age_days, 8);
  assert.equal(first.evidence.unresolved_questions, 2);
  assert.equal(first.evidence.unresolved_claims, 0);
  assert.equal(first.evidence.relevance, 1);
  assert.match(first.reason, /soil biosensor is unresolved: 2 open question\(s\)/);

  // AC1: one `unsupported` claim is enough to surface an idea with no questions.
  assert.equal(second.score, 1 * HALF_LIFE);
  assert.equal(second.evidence.unresolved_questions, 0);
  assert.equal(second.evidence.unresolved_claims, 1);
  assert.match(second.reason, /1 unresolved claim\(s\)/);

  assert.equal(
    data.items.some((item) => item.idea_id === "idea_digestnoise"),
    false,
    "a verified claim does not block the brief and must not resurface the idea",
  );
});

test("digest records one resurface.shown per ranked item in the digest week", () => {
  const db = join(dbDir, "digest-events.sqlite");
  const store = new Store(db);
  try {
    store.putIdea(alpha, "local");
    store.putIdea(beta, "local");
    store.putClaims(
      beta.id,
      [claim({ id: "clm_digestblocking", status: "unsupported" })],
      "local",
    );
  } finally {
    store.close();
  }

  const result = run(["digest", "--json"], {}, db);
  assert.equal(result.status, 0, result.stderr);
  const data = dataOf(result.stdout, "digest");
  assert.deepEqual(
    data.items.map((item) => item.idea_id),
    ["idea_digestalpha", "idea_digestbeta"],
  );

  const window = resurfacingDigestWindow(new Date(NOW));
  const verify = new Store(db);
  try {
    const shown = verify
      .listEvents("local")
      .filter((event) => event.type === "resurface.shown");
    assert.equal(shown.length, 2);
    assert.deepEqual(
      shown.map((event) => event.subject).sort(),
      ["idea_digestalpha", "idea_digestbeta"],
    );
    for (const event of shown) {
      const eventData = event.data as {
        owner_id: string;
        idea_id: string;
        digest_window: string;
        stable_id: string;
        principal_id: string;
        principal_kind: string;
      };
      assert.equal(eventData.owner_id, "local");
      assert.equal(eventData.idea_id, event.subject);
      assert.equal(eventData.digest_window, window);
      assert.equal(
        eventData.stable_id,
        resurfacingStableId("local", window, event.subject),
      );
      assert.equal(eventData.principal_id, "local");
      assert.equal(eventData.principal_kind, "human");
    }
  } finally {
    verify.close();
  }
});

test("digest: one human line per item, and an empty pool is a sentence", () => {
  const result = run(["digest"]);
  assert.equal(result.status, 0, result.stderr);
  const lines = result.stdout.trim().split("\n");
  assert.equal(lines.length, 2, `one line per item: ${result.stdout}`);
  assert.match(lines[0] ?? "", /idea_digestalpha/);
  assert.match(lines[0] ?? "", /1\.3459/, "the human line carries the score");
  assert.match(lines[0] ?? "", /2 open question\(s\), 0 unresolved claim\(s\)/);
  assert.match(lines[1] ?? "", /idea_digestbeta/);

  // An empty store is not an error: `off` is the only switch, not emptiness.
  const empty = run(["digest"], {}, ":memory:");
  assert.equal(empty.status, 0, empty.stderr);
  assert.equal(empty.stdout.trim().split("\n").length, 1);
  assert.equal(empty.stdout.includes('{"ok"'), false);
  assert.match(empty.stdout, /No ideas need attention right now/);
});

test("digest frequency: off empties the list, daily and weekly are accepted", () => {
  const off = run(["digest", "--json"], { LATENT_DIGEST_FREQUENCY: "off" });
  assert.equal(off.status, 0, off.stderr);
  const offData = dataOf(off.stdout, "digest");
  assert.deepEqual(offData.items, []);
  assert.equal(offData.generated_at, NOW, "off keeps generated_at");

  for (const frequency of ["daily", "weekly"]) {
    const result = run(["digest", "--json"], {
      LATENT_DIGEST_FREQUENCY: frequency,
    });
    assert.equal(result.status, 0, `${frequency}: ${result.stderr}`);
    assert.equal(result.stderr.includes("INVALID_FREQUENCY"), false);
  }
});

test("digest frequency: an unknown value is a named refusal", () => {
  const json = run(["digest", "--json"], { LATENT_DIGEST_FREQUENCY: "hourly" });
  assert.equal(json.status, 1);
  assert.equal(json.stdout, "");
  const failure = JSON.parse(json.stderr) as {
    ok: boolean;
    command: string;
    error: { code: string; message: string };
  };
  assert.equal(failure.ok, false);
  assert.equal(failure.command, "digest");
  assert.equal(failure.error.code, "INVALID_FREQUENCY");
  assert.match(failure.error.message, /LATENT_DIGEST_FREQUENCY/);

  const plain = run(["digest"], { LATENT_DIGEST_FREQUENCY: "hourly" });
  assert.equal(plain.status, 1);
  assert.equal(plain.stdout, "");
  assert.match(plain.stderr, /^INVALID_FREQUENCY: /);
});
