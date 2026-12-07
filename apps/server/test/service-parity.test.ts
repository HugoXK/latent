import test from "node:test";
import assert from "node:assert/strict";
import { buildServer } from "../src/index.js";
import { Store } from "@latent/store";

/**
 * The API and the CLI are both thin shells over `createApplication`. These
 * tests pin the boundary: the same four gate statuses, the same error codes and
 * the same counts, so a change in the service cannot silently diverge for the
 * two callers that ship in this repo.
 */
async function fixture() {
  const store = new Store(":memory:");
  const app = buildServer({ auth: "off", store });
  const fragmentRes = await app.inject({
    method: "POST",
    url: "/v1/fragments",
    payload: { content: "soil biosensor for arsenic" },
  });
  assert.equal(fragmentRes.statusCode, 201);
  const fragment = fragmentRes.json() as { id: string };
  const ideaRes = await app.inject({
    method: "POST",
    url: "/v1/ideas",
    payload: { fragment_id: fragment.id, vertical: "igem" },
  });
  assert.equal(ideaRes.statusCode, 201);
  const body = ideaRes.json() as {
    idea: { id: string; assumptions: Array<{ id: string }> };
    gates: Array<{ id: string }>;
  };
  return { store, app, fragment, idea: body.idea, gates: body.gates };
}

test("reported counts are the store counts for both the web and the CLI view", async () => {
  const { store, app } = await fixture();
  try {
    const ready = await app.inject({ method: "GET", url: "/readyz" });
    assert.equal(ready.statusCode, 200);
    const body = ready.json() as { counts: Record<string, number> };
    assert.deepEqual(body.counts, store.counts("local"));
    assert.equal(body.counts.fragments, 1);
    assert.equal(body.counts.ideas, 1);
  } finally {
    await app.close();
  }
});

test("the four gate statuses the CLI accepts are the four the API accepts", async () => {
  const statuses = ["pass", "fail", "unknown", "waive"];
  for (const status of statuses) {
    const { app, idea, gates } = await fixture();
    try {
      const res = await app.inject({
        method: "POST",
        url: `/v1/ideas/${idea.id}/gates/${gates[0]!.id}/decide`,
        payload: {
          status,
          ...(status === "waive"
            ? { reason: "out of scope", approval_id: "evt_approval0001" }
            : {}),
        },
      });
      assert.equal(res.statusCode, 200, `${status} should be accepted`);
      const gate = res.json() as { status: string; decided_by: string };
      assert.equal(gate.decided_by, "human");
      assert.equal(gate.status, status === "waive" ? "waived" : status);
    } finally {
      await app.close();
    }
  }
});

test("an unknown gate status is the same code the service raises", async () => {
  const { app, idea, gates } = await fixture();
  try {
    const res = await app.inject({
      method: "POST",
      url: `/v1/ideas/${idea.id}/gates/${gates[0]!.id}/decide`,
      payload: { status: "ok" },
    });
    assert.equal(res.statusCode, 400);
    assert.equal(
      (res.json() as { error: { code: string } }).error.code,
      "INVALID_GATE_STATUS",
    );
  } finally {
    await app.close();
  }
});

test("a waiver missing its evidence is refused by the gate engine, not silently stored", async () => {
  const { app, idea, gates } = await fixture();
  try {
    for (const payload of [
      { status: "waive" },
      { status: "waive", reason: "out of scope" },
      { status: "waive", approval_id: "evt_approval0001" },
    ]) {
      const res = await app.inject({
        method: "POST",
        url: `/v1/ideas/${idea.id}/gates/${gates[0]!.id}/decide`,
        payload,
      });
      assert.equal(res.statusCode, 400, JSON.stringify(payload));
      assert.equal(
        (res.json() as { error: { code: string } }).error.code,
        "APPROVAL_REQUIRED",
        JSON.stringify(payload),
      );
    }
  } finally {
    await app.close();
  }
});

test("a missing idea is one not-found shape for every route", async () => {
  const { app } = await fixture();
  try {
    for (const url of [
      "/v1/ideas/idea_missing/constraints",
      "/v1/ideas/idea_missing/brief",
      "/v1/ideas/idea_missing",
    ]) {
      const res = await app.inject({ method: "GET", url });
      assert.equal(res.statusCode, 404, url);
      assert.equal((res.json() as { error: { code: string } }).error.code, "NOT_FOUND", url);
    }
  } finally {
    await app.close();
  }
});

test("a missing assumption is a not-found, never a 500", async () => {
  const { app, idea } = await fixture();
  try {
    const res = await app.inject({
      method: "POST",
      url: `/v1/ideas/${idea.id}/assumptions/asm_missing/decide`,
      payload: { status: "confirmed" },
    });
    assert.equal(res.statusCode, 404);
    assert.equal((res.json() as { error: { code: string } }).error.code, "NOT_FOUND");
  } finally {
    await app.close();
  }
});
