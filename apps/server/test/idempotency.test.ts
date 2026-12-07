import test from "node:test";
import assert from "node:assert/strict";
import { request as httpRequest } from "node:http";
import { buildServer } from "../src/index.js";
import { Store } from "@latent/store";
import { TemplateReconstructor } from "@latent/adapters";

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
  return buildServer({ auth: "off", store });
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

/**
 * `docs/api.md` `## Idempotency`: the body is fingerprinted over canonical JSON,
 * so a retry that a client or proxy re-serialized with another field order is the
 * same request. Hashing `JSON.stringify(body)` instead would answer it
 * `409 IDEMPOTENCY_CONFLICT` against a key the caller already owns.
 */
test("a retry re-serialized with another field order replays instead of conflicting", async () => {
  const app = await server();
  const first = await post(app, { content: "re-serialized retry", privacy: "team" }, "key-order");
  assert.equal(first.statusCode, 201, first.body);
  const id = (first.json() as { id: string }).id;

  const replay = await post(app, { privacy: "team", content: "re-serialized retry" }, "key-order");
  assert.equal(replay.statusCode, 201, replay.body);
  assert.equal((replay.json() as { id: string }).id, id);
  assert.equal(String(replay.headers["idempotency-replayed"]), "true");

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

/**
 * Review B1: the reservation has to exist before the slow work, not after it.
 * Both requests here are in flight at once; one of them must wait for the other's
 * answer rather than write a second idea that `ON CONFLICT` would then hide.
 */
test("two concurrent retries on one key develop the idea once", async () => {
  const store = new Store(":memory:");
  // The template reconstructor resolves immediately, which hides the window: the
  // first handler finishes before the second begins. A model call is the case the
  // card describes, so the fake is slow on purpose.
  const template = new TemplateReconstructor();
  const slow = {
    reconstruct: async (input: Parameters<typeof template.reconstruct>[0]) => {
      await new Promise((resolve) => setTimeout(resolve, 40));
      return template.reconstruct(input);
    },
  };
  const app = buildServer({ auth: "off", store, reconstructor: slow });
  const fragment = await app.inject({
    method: "POST",
    url: "/v1/fragments",
    payload: { content: "arsenic in soil" },
  });
  const fragmentId = (fragment.json() as { id: string }).id;
  // The row count alone is not evidence: `putIdea` upserts on the fragment, so a
  // duplicated `develop` leaves one idea and hides its own cost. Counting the
  // writes is what distinguishes "one request answered twice" from "the work ran
  // twice and the loser's side effects were discarded".
  let puts = 0;
  const putIdea = store.putIdea.bind(store);
  store.putIdea = (idea, ownerId) => {
    puts += 1;
    putIdea(idea, ownerId);
  };
  const send = () =>
    app.inject({
      method: "POST",
      url: "/v1/ideas",
      payload: { fragment_id: fragmentId },
      headers: { "idempotency-key": "key-concurrent" },
    });
  const [first, second] = await Promise.all([send(), send()]);
  assert.equal(first.statusCode, 201, first.body);
  assert.equal(second.statusCode, 201, second.body);
  assert.equal((first.json() as { id: string }).id, (second.json() as { id: string }).id);
  assert.equal(puts, 1, "the second request waited, it did not develop the idea again");
  const list = await app.inject({ method: "GET", url: "/v1/ideas" });
  assert.equal((list.json() as { items: unknown[] }).items.length, 1);
});

test("a key is scoped to the route it was first used on", async () => {
  const app = await server();
  const key = "key-shared";
  const fragment = await post(app, { content: "route scoping probe" }, key);
  assert.equal(fragment.statusCode, 201);
  const fragmentId = (fragment.json() as { id: string }).id;

  // The same key on the other route is a new resource: not a replay of the
  // fragment answer, and not a conflict with it either.
  const idea = await app.inject({
    method: "POST",
    url: "/v1/ideas",
    payload: { fragment_id: fragmentId, vertical: "igem" },
    headers: { "idempotency-key": key },
  });
  assert.equal(idea.statusCode, 201);
  assert.equal(idea.headers["idempotency-replayed"], undefined);
  const fragments = await app.inject({ method: "GET", url: "/v1/fragments" });
  assert.equal((fragments.json() as { items: unknown[] }).items.length, 1);
});

/**
 * Review on #421 (blocking): the reservation must be released when the work
 * throws, not held until the 24-hour TTL. Without the release a transient
 * `SQLITE_BUSY` on the first capture turns every retry of that write into
 * `409 IDEMPOTENCY_IN_PROGRESS` for a day.
 */
test("a failed capture releases the key so the retry is a 201, not a 409", async () => {
  const store = new Store(":memory:");
  const putFragment = store.putFragment.bind(store);
  let attempts = 0;
  store.putFragment = (fragment, ownerId) => {
    attempts += 1;
    if (attempts === 1) throw new Error("transient write failure");
    putFragment(fragment, ownerId);
  };
  const app = buildServer({ auth: "off", store });
  const payload = { content: "a capture that fails once" };

  const first = await post(app, payload, "key-retry");
  assert.equal(first.statusCode, 500, first.body);
  assert.equal(
    store.getIdempotency("POST /v1/fragments:key-retry"),
    null,
    "the failed attempt releases the key",
  );

  const retry = await post(app, payload, "key-retry");
  assert.equal(retry.statusCode, 201, retry.body);
  assert.equal(retry.headers["idempotency-replayed"], undefined);
  const list = await app.inject({ method: "GET", url: "/v1/fragments" });
  assert.equal((list.json() as { items: unknown[] }).items.length, 1);
});

/**
 * `#170` review B1 — a repeated `Idempotency-Key` header is refused, not joined.
 * Node joins duplicate request headers with `", "`, so the old code stored a key
 * that matched neither value: a retry that sent the header once was a different
 * key and would write a second resource. `inject` cannot carry two header lines,
 * so this case runs against a real socket.
 */
test("two Idempotency-Key headers are 400, not one joined key", async () => {
  const store = new Store(":memory:");
  const app = buildServer({ auth: "off", store });
  await app.listen({ port: 0, host: "127.0.0.1" });
  try {
    const address = app.server.address();
    assert.ok(address !== null && typeof address === "object");
    const send = (path: string, payload: unknown, key: string | string[]) =>
      new Promise<{ status: number; body: string }>((resolve, reject) => {
        const req = httpRequest(
          {
            host: "127.0.0.1",
            port: address.port,
            path,
            method: "POST",
            headers: { "content-type": "application/json" },
          },
          (res) => {
            let text = "";
            res.setEncoding("utf8");
            res.on("data", (chunk: string) => (text += chunk));
            res.on("end", () => resolve({ status: res.statusCode ?? 0, body: text }));
          },
        );
        // An array value sends the header once per entry: two header lines.
        req.setHeader("idempotency-key", key);
        req.on("error", reject);
        req.end(JSON.stringify(payload));
      });
    const errorCode = (body: string) =>
      (JSON.parse(body) as { error: { code: string } }).error.code;

    const repeated = await send("/v1/fragments", { content: "two keys" }, ["first", "second"]);
    assert.equal(repeated.status, 400, repeated.body);
    assert.equal(errorCode(repeated.body), "INVALID_IDEMPOTENCY_KEY");
    assert.equal(store.counts("local").fragments, 0, "the refused request writes nothing");

    const single = await send("/v1/fragments", { content: "one key" }, "only-one");
    assert.equal(single.status, 201, single.body);
    assert.equal(store.counts("local").fragments, 1, "one header still captures");

    // The idea route reads the header through the same guard.
    const fragmentId = (JSON.parse(single.body) as { id: string }).id;
    const idea = await send("/v1/ideas", { fragment_id: fragmentId }, ["one", "two"]);
    assert.equal(idea.status, 400, idea.body);
    assert.equal(errorCode(idea.body), "INVALID_IDEMPOTENCY_KEY");
    assert.equal(store.counts("local").ideas, 0);
  } finally {
    await app.close();
  }
});
