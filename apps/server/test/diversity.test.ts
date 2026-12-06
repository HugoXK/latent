import test from "node:test";
import assert from "node:assert/strict";
import { buildServer } from "../src/index.js";
import { Store } from "@latent/store";
import type { Reconstructor } from "@latent/core";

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
  const app = buildServer({ store, reconstructor: nearCopies });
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
