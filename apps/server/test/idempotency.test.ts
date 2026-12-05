import test from "node:test";
import assert from "node:assert/strict";
import { buildServer } from "../src/index.js";
import { Store } from "@latent/store";

/**
 * `#170` AC1 — a retried POST must not become a second row.
 *
 * The contract `docs/api.md:54` prints today is the target one: the same
 * `Idempotency-Key` with the same body replays the first response
 * (`Idempotency-Replayed: true`), the same key with a different body is a
 * conflict, and a request without the header keeps behaving as it does now.
 */

type App = ReturnType<typeof buildServer>;
type Injected = Awaited<ReturnType<App["inject"]>>;

async function server(): Promise<App> {
  const store = new Store(":memory:");
  return buildServer({ store });
}

async function post(app: App, payload: Record<string, unknown>, key?: string): Promise<Injected> {
  const response = await app.inject({
    method: "POST",
    url: "/v1/fragments",
    payload,
    headers: key === undefined ? {} : { "idempotency-key": key },
  });
  return response as Injected;
}

test("the same key does not create a second fragment", async () => {
  const app = await server();
  const first = await post(app, { content: "phage therapy against biofilm" }, "key-a");
  assert.equal(first.statusCode, 201);
  const id = (first.json() as { id: string }).id;

  const replay = await post(app, { content: "phage therapy against biofilm" }, "key-a");
  assert.equal(replay.statusCode, 201);
  assert.equal((replay.json() as { id: string }).id, id);
  assert.equal(String(replay.headers["idempotency-replayed"]), "true");

  const list = await app.inject({ method: "GET", url: "/v1/fragments" });
  assert.equal((list.json() as { items: unknown[] }).items.length, 1);
});

test("a replayed idea is the first idea, not a twin", async () => {
  const app = await server();
  const fragment = await post(app, { content: "cheap nitrate assay for wells" }, "key-f");
  const fragmentId = (fragment.json() as { id: string }).id;
  const body = { fragment_id: fragmentId, vertical: "igem" };

  const first = await app.inject({
    method: "POST",
    url: "/v1/ideas",
    payload: body,
    headers: { "idempotency-key": "key-i" },
  });
  assert.equal(first.statusCode, 201);
  const replay = await app.inject({
    method: "POST",
    url: "/v1/ideas",
    payload: body,
    headers: { "idempotency-key": "key-i" },
  });
  assert.equal((replay.json() as { id: string }).id, (first.json() as { id: string }).id);
  assert.equal(String(replay.headers["idempotency-replayed"]), "true");
});

test("the same key with a different body is a conflict, not a second row", async () => {
  const app = await server();
  await post(app, { content: "soil biosensor for heavy metals" }, "key-b");
  const conflict = await post(app, { content: "something else entirely" }, "key-b");
  assert.equal(conflict.statusCode, 409);
  assert.equal((conflict.json() as { error: { code: string } }).error.code, "IDEMPOTENCY_CONFLICT");
  const list = await app.inject({ method: "GET", url: "/v1/fragments" });
  assert.equal((list.json() as { items: unknown[] }).items.length, 1);
});

test("without the header two posts are still two fragments", async () => {
  const app = await server();
  await post(app, { content: "soil biosensor for heavy metals" });
  await post(app, { content: "soil biosensor for heavy metals" });
  const list = await app.inject({ method: "GET", url: "/v1/fragments" });
  assert.equal((list.json() as { items: unknown[] }).items.length, 2);
});
