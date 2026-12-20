import test from "node:test";
import assert from "node:assert/strict";
import { buildServer } from "../src/index.js";
import { Store } from "@latent/store";
import type { Idea, Reconstructor } from "@latent/core";

/** Three near-copies of one sentence: the defect #195 refuses. */
const nearCopies: Reconstructor = {
  async reconstruct() {
    return {
      title: "soil lead reporter",
      one_liner: "A whole-cell reporter for soil lead.",
      hypotheses: [
        {
          variant: "conservative",
          statement: "Use a whole-cell reporter for soil lead detection.",
          confidence: 0.4,
          confidence_basis: "C",
        },
        {
          variant: "ambitious",
          statement: "Use a whole cell reporter to detect lead in soil.",
          confidence: 0.3,
          confidence_basis: "C",
        },
        {
          variant: "cross_domain",
          statement: "Measure soil lead with a whole-cell bioreporter.",
          confidence: 0.2,
          confidence_basis: "C",
        },
      ],
      assumptions: [],
      claims: [],
      open_questions: [],
    };
  },
};

test("near-copy variants answer 422 and store no idea (#195)", async () => {
  const store = new Store(":memory:");
  const app = buildServer({ auth: "off", store, reconstructor: nearCopies });
  try {
    const fragmentRes = await app.inject({
      method: "POST",
      url: "/v1/fragments",
      payload: { content: "a soil biosensor for lead" },
    });
    assert.equal(fragmentRes.statusCode, 201);
    const fragment = fragmentRes.json() as { id: string };

    const ideaRes = await app.inject({
      method: "POST",
      url: "/v1/ideas",
      payload: { fragment_id: fragment.id, vertical: "igem" },
    });
    assert.equal(ideaRes.statusCode, 422);
    const body = ideaRes.json() as {
      error: { code: string; message: string; details: { score: number; floor: number } };
    };
    assert.equal(body.error.code, "DIVERSITY_TOO_LOW");
    assert.ok(body.error.details.score < body.error.details.floor);
    assert.equal(body.error.details.floor, 0.25);
    // Nothing was written, so a retry with better variants is safe.
    assert.equal(store.listIdeas("local").length, 0);
  } finally {
    await app.close();
    store.close();
  }
});

/** An idea written before the gate existed: legal old data the gate now refuses. */
const legacyIdea: Idea = {
  id: "idea_legacy0001",
  version: 1,
  title: "a soil lead reporter stored before the gate",
  one_liner: "A whole-cell reporter for soil lead.",
  status: "viable",
  hypotheses: [
    {
      id: "hyp_legacy0001",
      variant: "conservative",
      statement: "Use a whole-cell reporter for soil lead detection.",
      confidence: 0.4,
      confidence_basis: "C",
    },
    {
      id: "hyp_legacy0002",
      variant: "ambitious",
      statement: "Use a whole cell reporter to detect lead in soil.",
      confidence: 0.3,
      confidence_basis: "C",
    },
    {
      id: "hyp_legacy0003",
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

test("compiling the brief of a row stored before the gate answers 422 (#444 F2)", async () => {
  const store = new Store(":memory:");
  const app = buildServer({ auth: "off", store, reconstructor: nearCopies });
  try {
    store.putIdea(legacyIdea, "local");
    const res = await app.inject({
      method: "POST",
      url: `/v1/ideas/${legacyIdea.id}/brief`,
    });
    assert.equal(res.statusCode, 422);
    const body = res.json() as {
      error: { code: string; message: string; details: { score: number; floor: number } };
    };
    assert.equal(body.error.code, "DIVERSITY_TOO_LOW");
    assert.ok(body.error.details.score < body.error.details.floor);
    assert.equal(body.error.details.floor, 0.25);
    // The refusal is read-only: the row is not rewritten and stays readable.
    const readBack = await app.inject({
      method: "GET",
      url: `/v1/ideas/${legacyIdea.id}`,
    });
    assert.equal(readBack.statusCode, 200);
    assert.equal((readBack.json() as { idea: { status: string } }).idea.status, "viable");
    assert.deepEqual(store.getIdea(legacyIdea.id, "local")?.hypotheses, legacyIdea.hypotheses);
  } finally {
    await app.close();
    store.close();
  }
});
