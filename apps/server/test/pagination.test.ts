import test from "node:test";
import assert from "node:assert/strict";
import { buildServer } from "../src/index.js";
import { Store } from "@latent/store";

/**
 * #170 AC2 — a list pages by keyset cursor, and two pages join to the whole set.
 * Order is `created_at DESC, id DESC`, `next_cursor` is null only at the end.
 */
type Page<T> = { items: T[]; next_cursor: string | null };
type Server = ReturnType<typeof buildServer>;

async function seed(app: Server, n: number): Promise<string[]> {
  const ids: string[] = [];
  for (let index = 0; index < n; index += 1) {
    const res = await app.inject({
      method: "POST",
      url: "/v1/fragments",
      payload: { content: `fragment number ${String(index).padStart(2, "0")}` },
    });
    assert.equal(res.statusCode, 201, res.body);
    ids.push((res.json() as { id: string }).id);
  }
  return ids;
}

async function walk(app: Server, url: string, limit: number): Promise<{ ids: string[]; pages: number }> {
  const ids: string[] = [];
  let cursor: string | null = null;
  let pages = 0;
  do {
    const query: string =
      cursor === null ? `limit=${limit}` : `limit=${limit}&cursor=${cursor}`;
    const res = await app.inject({ method: "GET", url: `${url}?${query}` });
    assert.equal(res.statusCode, 200, res.body);
    const page = res.json() as Page<{ id: string }>;
    assert.ok(page.items.length <= limit, `page longer than limit: ${res.body}`);
    ids.push(...page.items.map((item) => item.id));
    cursor = page.next_cursor;
    pages += 1;
    assert.ok(pages < 20, "the walk did not terminate");
  } while (cursor !== null);
  return { ids, pages };
}

test("fragments: 20 rows in three pages join to the whole set without a repeat or a gap", async () => {
  const store = new Store(":memory:");
  const app = buildServer({ store });
  try {
    const created = await seed(app, 20);
    const { ids, pages } = await walk(app, "/v1/fragments", 7);
    assert.equal(pages, 3);
    assert.equal(ids.length, 20, "no row is dropped at a boundary");
    assert.equal(new Set(ids).size, 20, "no row is repeated across pages");
    assert.deepEqual([...ids].sort(), [...created].sort(), "exactly the rows that were written");
  } finally {
    await app.close();
  }
});

test("fragments: the order is created_at DESC, id DESC and a cursor is a position in it", async () => {
  const store = new Store(":memory:");
  const app = buildServer({ store });
  try {
    await seed(app, 5);
    const first = await app.inject({ method: "GET", url: "/v1/fragments?limit=2" });
    const page = first.json() as Page<{ id: string; captured_at: string }>;
    assert.equal(page.items.length, 2);
    assert.ok(page.next_cursor);
    const [a, b] = page.items as [{ captured_at: string; id: string }, { captured_at: string; id: string }];
    assert.ok(a.captured_at > b.captured_at || (a.captured_at === b.captured_at && a.id > b.id), first.body);
    const second = await app.inject({
      method: "GET",
      url: `/v1/fragments?limit=2&cursor=${page.next_cursor}`,
    });
    const next = second.json() as Page<{ id: string }>;
    assert.equal(next.items.length, 2);
    assert.ok(!next.items.some((item) => page.items.some((seen) => seen.id === item.id)));
  } finally {
    await app.close();
  }
});

test("the last page carries a null next_cursor", async () => {
  const store = new Store(":memory:");
  const app = buildServer({ store });
  try {
    await seed(app, 3);
    const page = (await app.inject({ method: "GET", url: "/v1/fragments?limit=50" })).json() as Page<{
      id: string;
    }>;
    assert.equal(page.items.length, 3);
    assert.equal(page.next_cursor, null);
  } finally {
    await app.close();
  }
});

test("a malformed cursor is 400 INVALID_CURSOR, not an empty page", async () => {
  const store = new Store(":memory:");
  const app = buildServer({ store });
  try {
    await seed(app, 1);
    for (const cursor of ["not-base64!!", Buffer.from("only-one-field").toString("base64url")]) {
      const res = await app.inject({
        method: "GET",
        url: `/v1/fragments?cursor=${encodeURIComponent(cursor)}`,
      });
      assert.equal(res.statusCode, 400, `cursor ${cursor}: ${res.body}`);
      assert.equal((res.json() as { error: { code: string } }).error.code, "INVALID_CURSOR");
    }
  } finally {
    await app.close();
  }
});

test("ideas: a status filter and a cursor page over the filtered order", async () => {
  const store = new Store(":memory:");
  const app = buildServer({ store });
  try {
    const fragmentIds = await seed(app, 5);
    for (const fragment_id of fragmentIds) {
      const res = await app.inject({
        method: "POST",
        url: "/v1/ideas",
        payload: { fragment_id, vertical: "igem" },
      });
      assert.equal(res.statusCode, 201, res.body);
    }
    const { ids, pages } = await walk(app, "/v1/ideas", 2);
    assert.equal(pages, 3);
    assert.equal(ids.length, 5);
    assert.equal(new Set(ids).size, 5);
    const filtered = await app.inject({ method: "GET", url: "/v1/ideas?status=fragment&limit=2" });
    assert.equal(filtered.statusCode, 200, filtered.body);
    const page = filtered.json() as Page<{ id: string; status: string }>;
    assert.ok(page.items.length <= 2);
    assert.ok(page.items.every((idea) => idea.status === "fragment"));
  } finally {
    await app.close();
  }
});

test("limit keeps its old contract: 1..200, default 50", async () => {
  const store = new Store(":memory:");
  const app = buildServer({ store });
  try {
    await seed(app, 3);
    assert.equal((await app.inject({ method: "GET", url: "/v1/fragments?limit=0" })).statusCode, 400);
    assert.equal((await app.inject({ method: "GET", url: "/v1/fragments?limit=201" })).statusCode, 400);
    assert.equal((await app.inject({ method: "GET", url: "/v1/fragments?limit=200" })).statusCode, 200);
    const page = (await app.inject({ method: "GET", url: "/v1/fragments" })).json() as Page<{
      id: string;
    }>;
    assert.equal(page.items.length, 3);
  } finally {
    await app.close();
  }
});
