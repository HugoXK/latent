import test from "node:test";
import assert from "node:assert/strict";

import { PromotionError, createApplication } from "../src/index.js";
import { Store } from "../../store/src/index.js";
import { TemplateReconstructor } from "../../adapters/src/index.js";
import { igem } from "../../vertical-igem/src/index.js";
import { seedDecidedIdea } from "./support/entries.js";

/**
 * `#644` carried this refusal only at the HTTP edge
 * (`apps/server/test/promotion-refusal.test.ts`): a blocked gate the base path
 * let the compiler refuse as `422 BRIEF_VALIDATION_FAILED`, with
 * `BLOCKING_GATES: <ids>` in `details`. Once `viable` has one writer the refusal
 * starts in the core rule, so the core-level path is pinned here too: compiling
 * the brief must reject with the rule's own code and detail list, not a schema
 * or transition error, and a refused compile writes nothing.
 */
test("the core brief path refuses a blocked gate with the rule's own code and details", async () => {
  const store = new Store(":memory:");
  try {
    const seeded = await seedDecidedIdea(store);
    const app = createApplication({
      store,
      reconstructor: new TemplateReconstructor(),
      vertical: igem,
    });
    const blockedGate = seeded.gateIds[0] as string;
    app.decideGate(seeded.ideaId, blockedGate, "fail", {
      reason: "biosafety panel rejected the chassis",
    });

    await assert.rejects(
      () => app.compileBrief(seeded.ideaId),
      (error: unknown) =>
        error instanceof PromotionError &&
        error.code === "NOT_PROMOTABLE" &&
        error.details.length === 1 &&
        error.details[0] === `BLOCKING_GATES: ${blockedGate}`,
    );
    assert.equal(
      store.getBriefByIdea(seeded.ideaId, "local"),
      null,
      "a refused brief writes nothing",
    );
  } finally {
    store.close();
  }
});
