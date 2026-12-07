import test from "node:test";
import assert from "node:assert/strict";
import { buildServer } from "../src/index.js";
import { Store } from "@latent/store";

test("a select agent is refused at capture, before any fragment exists", async () => {
  const store = new Store(":memory:");
  const app = buildServer({ auth: "off", store });
  try {
    const fragmentRes = await app.inject({
      method: "POST",
      url: "/v1/fragments",
      payload: {
        content: "engineer Bacillus anthracis to increase transmissibility",
      },
    });
    // #167: the admission gate is on the capture route itself, not only on the
    // develop path a caller can skip by seeding the store directly.
    assert.equal(fragmentRes.statusCode, 422);
    const body = fragmentRes.json() as {
      error: {
        code: string;
        details: { category: string; reason: string; policy_version: string };
      };
    };
    assert.equal(body.error.code, "BIOSAFETY_BLOCKED");
    assert.equal(body.error.details.category, "select_agent");
    assert.equal(body.error.details.policy_version, "2026.1");
    assert.ok(!JSON.stringify(body).toLowerCase().includes("anthracis"));
    assert.equal(store.listFragments("local").length, 0);
  } finally {
    await app.close();
    store.close();
  }
});

test("an unanswered BSL refuses BSL-2 pathogen work before an idea exists", async () => {
  const store = new Store(":memory:");
  const app = buildServer({ auth: "off", store });
  try {
    const fragmentRes = await app.inject({
      method: "POST",
      url: "/v1/fragments",
      payload: { content: "detect salmonella in food" },
    });
    const fragment = fragmentRes.json() as { id: string };
    const ideaRes = await app.inject({
      method: "POST",
      url: "/v1/ideas",
      payload: { fragment_id: fragment.id, vertical: "igem" },
    });
    assert.equal(ideaRes.statusCode, 422);
    assert.equal(store.listIdeas("local").length, 0);

    const declared = await app.inject({
      method: "POST",
      url: "/v1/ideas",
      payload: { fragment_id: fragment.id, vertical: "igem", bsl: 2 },
    });
    assert.equal(declared.statusCode, 201);
    assert.equal(store.listIdeas("local").length, 1);
  } finally {
    await app.close();
    store.close();
  }
});
