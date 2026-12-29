import test from "node:test";
import assert from "node:assert/strict";
import { Store } from "@latent/store";
import { TemplateReconstructor } from "../../adapters/src/index.js";
import { igem } from "../../vertical-igem/src/index.js";
import { createApplication } from "../src/index.js";
import type { Fragment } from "../src/index.js";

const NOW = "2026-12-24T00:00:00.000Z";

const fragment: Fragment = {
  id: "frg_750afterwrites",
  captured_at: NOW,
  kind: "text",
  content: "a soil biosensor for arsenic",
  privacy: "private",
  schema_version: "1.0.0",
};

/**
 * `#750` — `afterWrites` is part of the durable commit, so its result must be
 * synchronous. A thenable returned from the hook is refused by the transaction
 * before COMMIT; the idea, claims, gates and events must not survive.
 */
test("develop refuses a thenable afterWrites return and writes nothing (#750)", async () => {
  const store = new Store(":memory:");
  try {
    // Seed the input directly so the only possible events are the ones the
    // failed develop would write.
    store.putFragment(fragment, "local");
    const app = createApplication({
      store,
      reconstructor: new TemplateReconstructor(),
      vertical: igem,
      clock: () => NOW,
    });

    let thenCalled = false;
    const thenable = {
      then() {
        thenCalled = true;
      },
    };

    await assert.rejects(
      () => app.develop(fragment.id, { afterWrites: () => thenable }),
      (error: unknown) =>
        error instanceof Error &&
        /thenable|synchronous|afterWrites/i.test(error.message),
    );
    assert.equal(thenCalled, false, "the hook result is refused, not awaited or called");

    const counts = store.counts("local");
    assert.equal(counts.fragments, 1, "the input fragment is untouched");
    assert.equal(counts.ideas, 0, "the failed develop writes no idea");
    assert.equal(counts.claims, 0, "the failed develop writes no claims");
    assert.equal(counts.gates, 0, "the failed develop writes no gates");
    assert.equal(counts.constraints, 0, "the failed develop writes no constraint state");

    const types = store.listEvents("local").map((event) => event.type);
    assert.equal(
      types.filter((type) => type === "fragment.captured").length,
      0,
      "the failed develop writes no fragment.captured event",
    );
    assert.equal(
      types.filter((type) => type === "idea.developed").length,
      0,
      "the failed develop writes no idea.developed event",
    );
    assert.deepEqual(types, [], "the failed develop writes no event at all");
  } finally {
    store.close();
  }
});
