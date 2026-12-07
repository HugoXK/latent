import test from "node:test";
import assert from "node:assert/strict";
import { Store } from "@latent/store";
import { createApplication } from "../src/application.js";
import type { Idea } from "../src/types.js";
import type { AgentRuntime, Reconstructor } from "../src/ports.js";
import type { VerticalPack } from "../src/vertical.js";

/**
 * #55: incubation goes through the `AgentRuntime` port. The contract is the
 * seam, not a network call: one `schedule` with a job-scoped descriptor, then
 * exactly one observable `job.scheduled` event — or, when the runtime refuses,
 * no event at all. A local "success" would hide a job that was never queued.
 */

const idea: Idea = {
  id: "idea_incubate1",
  version: 1,
  title: "an idea",
  one_liner: "one line",
  status: "incubating",
  hypotheses: [
    {
      id: "hyp_aaaaaaaa",
      variant: "conservative",
      statement: "do the thing",
      confidence: 0.4,
      confidence_basis: "C",
    },
  ],
  assumptions: [],
  claims: [],
  schema_version: "1.0.0",
};

const vertical: VerticalPack = {
  id: "test",
  name: "Test",
  variables: [],
  questions: [],
  gates: [],
  briefTemplate: "brief",
};

const reconstructor: Reconstructor = {
  async reconstruct() {
    throw new Error("not used");
  },
};

const AT = "2026-12-03T00:00:00.000Z";

interface Recorded {
  id: string;
  kind: string;
  payload: unknown;
}

function fakeRuntime(
  ref = "fly_test_1",
  failure?: Error,
): AgentRuntime & { calls: Recorded[] } {
  const calls: Recorded[] = [];
  return {
    calls,
    async schedule(job) {
      calls.push(job as Recorded);
      if (failure) throw failure;
      return { ref };
    },
    async cancel() {},
  };
}

function audit(
  store: Store,
  subject: string,
): Array<{ at: string; type: string; data: unknown }> {
  return store
    .listEvents("local", subject)
    .filter((event) => event.type === "job.scheduled")
    .map((event) => ({ at: event.at, type: event.type, data: event.data }));
}

test("startIncubation schedules one job-scoped run and records exactly one event", async () => {
  const store = new Store();
  store.putIdea(idea, "local");
  const runtime = fakeRuntime();
  const app = createApplication({
    store,
    reconstructor,
    vertical,
    clock: () => AT,
    runtime,
  });

  const fetchBefore = globalThis.fetch;
  let fetched = false;
  globalThis.fetch = (async () => {
    fetched = true;
    throw new Error("network forbidden");
  }) as typeof fetch;

  try {
    const result = await app.startIncubation(idea.id);

    assert.equal(runtime.calls.length, 1);
    const call = runtime.calls[0];
    assert.ok(call);
    assert.equal(call.kind, "incubate");
    assert.deepEqual(call.payload, {
      seed: { type: "idea", id: idea.id },
      since: AT,
    });
    assert.equal(call.id, result.job_id);
    assert.match(result.job_id, /^job_/);
    assert.equal(result.ref, "fly_test_1");
    assert.equal(fetched, false, "the port seam performs no I/O of its own");

    const events = audit(store, idea.id);
    assert.equal(events.length, 1);
    assert.equal(events[0]?.at, AT);
    const data = events[0]?.data as { job_id?: string; ref?: string };
    assert.equal(data.job_id, result.job_id);
    assert.equal(data.ref, "fly_test_1");
  } finally {
    globalThis.fetch = fetchBefore;
    store.close();
  }
});

test("a refused schedule writes no job.scheduled event and rejects with the runtime error", async () => {
  const store = new Store();
  store.putIdea(idea, "local");
  const runtime = fakeRuntime("unused", new Error("RUNTIME_UNAVAILABLE"));
  const app = createApplication({
    store,
    reconstructor,
    vertical,
    clock: () => AT,
    runtime,
  });

  try {
    await assert.rejects(app.startIncubation(idea.id), /RUNTIME_UNAVAILABLE/);
    assert.equal(runtime.calls.length, 1);
    assert.deepEqual(audit(store, idea.id), []);
  } finally {
    store.close();
  }
});

test("a missing runtime fails closed instead of queueing locally", async () => {
  const store = new Store();
  store.putIdea(idea, "local");
  const app = createApplication({
    store,
    reconstructor,
    vertical,
    clock: () => AT,
  });

  try {
    await assert.rejects(app.startIncubation(idea.id), (error: unknown) => {
      assert.equal((error as { code?: string }).code, "RUNTIME_UNAVAILABLE");
      return true;
    });
    assert.deepEqual(audit(store, idea.id), []);
  } finally {
    store.close();
  }
});

test("an unknown idea is refused before the runtime is called", async () => {
  const store = new Store();
  const runtime = fakeRuntime();
  const app = createApplication({
    store,
    reconstructor,
    vertical,
    clock: () => AT,
    runtime,
  });

  try {
    await assert.rejects(app.startIncubation("idea_missing1"), /idea not found/);
    assert.equal(runtime.calls.length, 0);
  } finally {
    store.close();
  }
});
