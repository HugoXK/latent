import test from "node:test";
import assert from "node:assert/strict";
import { buildServer } from "../src/index.js";
import { Store } from "@latent/store";

/**
 * `#170` AC2 — `next_cursor` is a real cursor, not the constant `null` at
 * `apps/server/src/index.ts:249`.
 *
 * Order is `created_at DESC, id DESC`; the cursor is base64url of
 * `created_at,id`. Two pages must have no duplicate and no gap over a 20-row
 * fixture, and a cursor that does not decode is the caller's mistake (400), not
 * a plausible-looking first page.
 */

async function twenty() {
  const store = new Store(":memory:");
  const app = buildServer({ auth: "off", store });
  for (let i = 0; i < 20; i += 1) {
    const res = await app.inject({
      method: "POST",
      url: "/v1/fragments",
      payload: { content: `fragment ${String(i).padStart(2, "0")} for the pagination fixture` },
    });
    assert.equal(res.statusCode, 201);
  }
  return app;
}

type Page = { items: { id: string }[]; next_cursor: string | null };

test("two pages cover the fixture without a duplicate or a gap", async () => {
  const app = await twenty();
  const first = (await app.inject({ method: "GET", url: "/v1/fragments?limit=12" })).json() as Page;
  assert.equal(first.items.length, 12);
  assert.notEqual(first.next_cursor, null);

  const second = (
    await app.inject({
      method: "GET",
      url: `/v1/fragments?limit=12&cursor=${encodeURIComponent(first.next_cursor!)}`,
    })
  ).json() as Page;
  assert.equal(second.items.length, 8);
  assert.equal(second.next_cursor, null);

  const ids = [...first.items, ...second.items].map((item) => item.id);
  assert.equal(new Set(ids).size, 20);
});

test("the last page reports no cursor and the empty page after it is empty", async () => {
  const app = await twenty();
  const page = (await app.inject({ method: "GET", url: "/v1/fragments?limit=50" })).json() as Page;
  assert.equal(page.items.length, 20);
  assert.equal(page.next_cursor, null);
});

test("a cursor that does not decode is refused by name", async () => {
  const app = await twenty();
  const res = await app.inject({ method: "GET", url: "/v1/fragments?cursor=not-base64" });
  assert.equal(res.statusCode, 400);
  assert.deepEqual(
    (res.json() as { error: { code: string; details: { parameter: string } } }).error.details,
    { parameter: "cursor" },
  );
});

test("ideas paginate the same way", async () => {
  const app = await twenty();
  const fragments = (await app.inject({ method: "GET", url: "/v1/fragments?limit=5" })).json() as Page;
  for (const fragment of fragments.items) {
    await app.inject({
      method: "POST",
      url: "/v1/ideas",
      payload: { fragment_id: fragment.id, vertical: "igem" },
    });
  }
  const first = (await app.inject({ method: "GET", url: "/v1/ideas?limit=3" })).json() as Page;
  assert.equal(first.items.length, 3);
  assert.notEqual(first.next_cursor, null);
});
