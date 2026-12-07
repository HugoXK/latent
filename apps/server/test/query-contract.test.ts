import test from "node:test";
import assert from "node:assert/strict";
import { buildServer } from "../src/index.js";
import { Store } from "@latent/store";

/**
 * S6 — GET /v1/ideas and GET /v1/fragments query contract.
 * AC (Fledge Product, 2026-12-03T18:0xZ): invalid `status`/`limit` values are
 * rejected with 400 INVALID_QUERY and `details.parameter` naming the offending
 * parameter. Defaults apply only when the parameter is absent. `limit=050` is
 * 50. When both are invalid the first in validation order (status, then limit)
 * wins.
 */

type ErrBody = { error: { code: string; message: string; details?: { parameter?: string } } };

async function seeded() {
  const store = new Store(":memory:");
  const app = buildServer({ auth: "off", store });
  const fragmentIds: string[] = [];
  for (const content of [
    "soil biosensor for heavy metals",
    "cheap nitrate assay for wells",
    "phage therapy against biofilm",
  ]) {
    const res = await app.inject({ method: "POST", url: "/v1/fragments", payload: { content } });
    assert.equal(res.statusCode, 201);
    fragmentIds.push((res.json() as { id: string }).id);
  }
  for (const fragment_id of fragmentIds.slice(0, 2)) {
    const res = await app.inject({
      method: "POST",
      url: "/v1/ideas",
      payload: { fragment_id, vertical: "igem" },
    });
    assert.equal(res.statusCode, 201);
  }
  return app;
}

function assertInvalid(res: { statusCode: number; body: string }, parameter: "status" | "limit") {
  assert.equal(res.statusCode, 400, `expected 400, body: ${res.body}`);
  const body = JSON.parse(res.body) as ErrBody;
  assert.equal(body.error.code, "INVALID_QUERY", res.body);
  assert.equal(body.error.details?.parameter, parameter, res.body);
  assert.equal(body.error.message.length > 0, true);
}

test("ideas: status=bogus is rejected as INVALID_QUERY on status", async () => {
  const app = await seeded();
  try {
    assertInvalid(await app.inject({ method: "GET", url: "/v1/ideas?status=bogus" }), "status");
  } finally {
    await app.close();
  }
});

test("ideas: empty status is present-and-invalid, not absent", async () => {
  const app = await seeded();
  try {
    assertInvalid(await app.inject({ method: "GET", url: "/v1/ideas?status=" }), "status");
  } finally {
    await app.close();
  }
});

// The two shapes below are the ones the card adds to the measured artifact:
// `%2B50` puts the literal `+50` in front of the parser (a raw `+` would decode
// to a space), and the trailing `""` sends `?limit=` — present, not absent.
for (const raw of ["0", "-3", "2.5", "201", "abc", "2e3", "%2B50", ""]) {
  test(`fragments: limit=${raw || "<empty>"} is rejected as INVALID_QUERY on limit`, async () => {
    const app = await seeded();
    try {
      assertInvalid(
        await app.inject({ method: "GET", url: `/v1/fragments?limit=${raw}` }),
        "limit",
      );
    } finally {
      await app.close();
    }
  });
}

test("ideas: limit=0 is rejected as well (no mixed tolerance)", async () => {
  const app = await seeded();
  try {
    assertInvalid(await app.inject({ method: "GET", url: "/v1/ideas?limit=0" }), "limit");
  } finally {
    await app.close();
  }
});

test("validation order is pinned: status is named before limit", async () => {
  const app = await seeded();
  try {
    assertInvalid(
      await app.inject({ method: "GET", url: "/v1/ideas?status=bogus&limit=0" }),
      "status",
    );
  } finally {
    await app.close();
  }
});

test("limit=050 is accepted as 50, same result as the default page", async () => {
  const app = await seeded();
  try {
    const padded = await app.inject({ method: "GET", url: "/v1/fragments?limit=050" });
    const plain = await app.inject({ method: "GET", url: "/v1/fragments" });
    assert.equal(padded.statusCode, 200, padded.body);
    assert.deepEqual(
      (padded.json() as { items: unknown[] }).items,
      (plain.json() as { items: unknown[] }).items,
    );
  } finally {
    await app.close();
  }
});

test("still 200: no parameters, limit=1, limit=200", async () => {
  const app = await seeded();
  try {
    const all = await app.inject({ method: "GET", url: "/v1/fragments" });
    assert.equal(all.statusCode, 200, all.body);
    assert.equal((all.json() as { items: unknown[] }).items.length, 3);

    const one = await app.inject({ method: "GET", url: "/v1/fragments?limit=1" });
    assert.equal(one.statusCode, 200, one.body);
    assert.equal((one.json() as { items: unknown[] }).items.length, 1);

    const max = await app.inject({ method: "GET", url: "/v1/fragments?limit=200" });
    assert.equal(max.statusCode, 200, max.body);
    assert.equal((max.json() as { items: unknown[] }).items.length, 3);

    const noStatus = await app.inject({ method: "GET", url: "/v1/ideas" });
    assert.equal(noStatus.statusCode, 200, noStatus.body);
    assert.equal((noStatus.json() as { items: unknown[] }).items.length, 2);
  } finally {
    await app.close();
  }
});

test("still 200: all nine legal statuses", async () => {
  const app = await seeded();
  try {
    for (const status of [
      "fragment",
      "developed",
      "incubating",
      "verifying",
      "viable",
      "parked",
      "killed",
      "briefed",
      "learned",
    ]) {
      const res = await app.inject({ method: "GET", url: `/v1/ideas?status=${status}` });
      assert.equal(res.statusCode, 200, `${status}: ${res.body}`);
      const items = (res.json() as { items: Array<{ status: string }> }).items;
      assert.equal(items.every((item) => item.status === status), true, status);
    }
  } finally {
    await app.close();
  }
});
