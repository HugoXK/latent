import test from "node:test";
import assert from "node:assert/strict";

import { createApplication } from "@latent/core";
import { Store } from "@latent/store";

import { buildServer } from "../src/index.js";
import { TemplateReconstructor } from "../../../packages/adapters/src/index.js";
import { igem } from "../../../packages/vertical-igem/src/index.js";
import { seedDecidedIdea } from "../../../packages/core/test/support/entries.js";

test("a blocked gate answers the base path's 422, with the issue in details", async () => {
  // The base path reached `viable` through the bare transition and let the
  // compiler refuse the gate as `422 BRIEF_VALIDATION_FAILED` with
  // `BLOCKING_GATES: <ids>` in `details`. `viable` now has one writer, so the
  // refusal starts in `state.promote`; the route must answer that same 422 and
  // issue list instead of the 409 a plain `TransitionError` would get.
  const store = new Store(":memory:");
  const app = buildServer({ auth: "off", store });
  try {
    const seeded = await seedDecidedIdea(store);
    const service = createApplication({
      store,
      reconstructor: new TemplateReconstructor(),
      vertical: igem,
    });
    const blockedGate = seeded.gateIds[0] as string;
    service.decideGate(seeded.ideaId, blockedGate, "fail", {
      reason: "biosafety panel rejected the chassis",
    });

    const refused = await app.inject({
      method: "POST",
      url: `/v1/ideas/${seeded.ideaId}/brief`,
    });
    assert.equal(refused.statusCode, 422, refused.body);
    const body = refused.json() as {
      error?: { code?: string; message?: string; details?: string[] };
    };
    assert.equal(body.error?.code, "NOT_PROMOTABLE");
    assert.deepEqual(body.error?.details, [`BLOCKING_GATES: ${blockedGate}`]);
    assert.equal(
      store.getBriefByIdea(seeded.ideaId, "local"),
      null,
      "a refused brief writes nothing",
    );
  } finally {
    await app.close();
    store.close();
  }
});
