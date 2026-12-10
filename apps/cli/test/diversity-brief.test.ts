import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { Store } from "@latent/store";
import type { Idea } from "@latent/core";

const root = fileURLToPath(new URL("../../..", import.meta.url));
const cli = join(root, "apps/cli/src/index.ts");
const dbPath = join(tmpdir(), `latent-diversity-${process.pid}-${Date.now()}.sqlite`);

/** An idea written before the gate existed: legal old data the gate now refuses. */
const legacyIdea: Idea = {
  id: "idea_legacy0002",
  version: 1,
  title: "a soil lead reporter stored before the gate",
  one_liner: "A whole-cell reporter for soil lead.",
  status: "viable",
  hypotheses: [
    {
      id: "hyp_legacy0011",
      variant: "conservative",
      statement: "Use a whole-cell reporter for soil lead detection.",
      confidence: 0.4,
      confidence_basis: "C",
    },
    {
      id: "hyp_legacy0012",
      variant: "ambitious",
      statement: "Use a whole cell reporter to detect lead in soil.",
      confidence: 0.3,
      confidence_basis: "C",
    },
    {
      id: "hyp_legacy0013",
      variant: "cross_domain",
      statement: "Measure soil lead with a whole-cell bioreporter.",
      confidence: 0.2,
      confidence_basis: "C",
    },
  ],
  assumptions: [],
  claims: [],
  open_questions: [],
  // The row predates the diversity gate (#444 F2) but its promotion is lawful:
  // `#158` refuses a viable row with no record at all, which is a different defect.
  promotion: {
    actor: { kind: "human", id: "legacy" },
    at: "2026-11-01T00:00:00.000Z",
    gate_ids: ["gate_legacy_diversity"],
    mode: "gates",
  },
  schema_version: "1.0.0",
};

function cleanup(): void {
  for (const path of [dbPath, `${dbPath}-wal`, `${dbPath}-shm`]) {
    if (existsSync(path)) rmSync(path, { force: true });
  }
}

test("latent brief on a row stored before the gate is DIVERSITY_BLOCKED, exit 3 (#444 F2)", () => {
  const store = new Store(dbPath);
  try {
    store.putIdea(legacyIdea, "local");
  } finally {
    store.close();
  }

  const res = spawnSync(
    process.execPath,
    ["--import", "tsx", cli, "brief", legacyIdea.id, "--json"],
    {
      cwd: root,
      env: { ...process.env, LATENT_DB_PATH: dbPath },
      encoding: "utf8",
    },
  );
  try {
    assert.equal(res.status, 3, res.stderr);
    const body = JSON.parse(res.stderr) as {
      ok: boolean;
      command: string;
      error: {
        code: string;
        message: string;
        details: { diversity_code: string; score: number; floor: number };
      };
    };
    assert.equal(body.ok, false);
    assert.equal(body.error.code, "DIVERSITY_BLOCKED");
    assert.equal(body.error.details.diversity_code, "DIVERSITY_TOO_LOW");
    assert.ok(body.error.details.score < body.error.details.floor);
    assert.equal(body.error.details.floor, 0.25);

    // The refusal is read-only: the row is still there, still viable.
    const after = new Store(dbPath);
    try {
      const stored = after.getIdea(legacyIdea.id, "local");
      assert.equal(stored?.status, "viable");
      assert.deepEqual(stored?.hypotheses, legacyIdea.hypotheses);
    } finally {
      after.close();
    }
  } finally {
    cleanup();
  }
});
