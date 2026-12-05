import test from "node:test";
import assert from "node:assert/strict";
import { buildServer } from "../src/index.js";
import { Store } from "@latent/store";
import { TemplateReconstructor } from "@latent/adapters";

/**
 * #170 AC1 — a retried write is not a second write: same key and body replays
 * the first response, same key with another body is 409, no key is unchanged.
 */
type Err = { error: { code: string } };
const key = (value: string) => ({ headers: { "idempotency-key": value } });

test("the same key does not create a second fragment", async () => {
  const store = new Store(":memory:");
  const app = buildServer({ store });
  try {
    const payload = { content: "a phage cocktail for biofilm" };
    const first = await app.inject({ method: "POST", url: "/v1/fragments", payload, ...key("k1") });
    const second = await app.inject({ method: "POST", url: "/v1/fragments", payload, ...key("k1") });
    assert.equal(first.statusCode, 201, first.body);
    assert.equal(second.statusCode, 201, second.body);
    assert.equal((second.json() as { id: string }).id, (first.json() as { id: string }).id);
    assert.equal(second.headers["idempotency-replayed"], "true");
    assert.equal(first.headers["idempotency-replayed"], undefined);
    assert.equal(store.counts().fragments, 1);
  } finally {
    await app.close();
  }
});

test("a different key with the same body is a second fragment", async () => {
  const store = new Store(":memory:");
  const app = buildServer({ store });
  try {
    const payload = { content: "same words, different key" };
    const first = await app.inject({ method: "POST", url: "/v1/fragments", payload, ...key("a") });
    const second = await app.inject({ method: "POST", url: "/v1/fragments", payload, ...key("b") });
    assert.equal(first.statusCode, 201);
    assert.equal(second.statusCode, 201);
    assert.notEqual((first.json() as { id: string }).id, (second.json() as { id: string }).id);
    assert.equal(store.counts().fragments, 2);
  } finally {
    await app.close();
  }
});

test("no key keeps the old behaviour: every POST is a write", async () => {
  const store = new Store(":memory:");
  const app = buildServer({ store });
  try {
    const payload = { content: "no idempotency key here" };
    const first = await app.inject({ method: "POST", url: "/v1/fragments", payload });
    const second = await app.inject({ method: "POST", url: "/v1/fragments", payload });
    assert.equal(first.statusCode, 201);
    assert.equal(second.statusCode, 201);
    assert.equal(store.counts().fragments, 2);
  } finally {
    await app.close();
  }
});

test("the same key with a different body is a conflict, not a replay", async () => {
  const store = new Store(":memory:");
  const app = buildServer({ store });
  try {
    const first = await app.inject({
      method: "POST",
      url: "/v1/fragments",
      payload: { content: "the first body" },
      ...key("k-conflict"),
    });
    assert.equal(first.statusCode, 201, first.body);
    const second = await app.inject({
      method: "POST",
      url: "/v1/fragments",
      payload: { content: "a different body" },
      ...key("k-conflict"),
    });
    assert.equal(second.statusCode, 409, second.body);
    assert.equal((second.json() as Err).error.code, "IDEMPOTENCY_CONFLICT");
    assert.equal(store.counts().fragments, 1, "a conflict writes nothing");
    const replay = await app.inject({
      method: "POST",
      url: "/v1/fragments",
      payload: { content: "the first body" },
      ...key("k-conflict"),
    });
    assert.equal(replay.statusCode, 201);
    assert.equal(replay.headers["idempotency-replayed"], "true");
    assert.equal(store.counts().fragments, 1);
  } finally {
    await app.close();
  }
});

test("an idea POST replays its first payload and develops one idea", async () => {
  const store = new Store(":memory:");
  const app = buildServer({ store });
  try {
    const fragment = await app.inject({
      method: "POST",
      url: "/v1/fragments",
      payload: { content: "a low-cost nitrate assay for wells" },
    });
    const payload = { fragment_id: (fragment.json() as { id: string }).id, vertical: "igem" };
    const first = await app.inject({ method: "POST", url: "/v1/ideas", payload, ...key("idea-1") });
    assert.equal(first.statusCode, 201, first.body);
    const second = await app.inject({ method: "POST", url: "/v1/ideas", payload, ...key("idea-1") });
    assert.equal(second.statusCode, 201, second.body);
    assert.equal(second.headers["idempotency-replayed"], "true");
    assert.deepEqual(second.json(), first.json(), "the replayed body is byte-identical");
    assert.equal(store.counts().ideas, 1);
  } finally {
    await app.close();
  }
});

test("a rejected request does not burn the key, and an empty header is 400", async () => {
  const store = new Store(":memory:");
  const app = buildServer({ store });
  try {
    const rejected = await app.inject({
      method: "POST",
      url: "/v1/fragments",
      payload: { content: 42 },
      ...key("k-retry"),
    });
    assert.equal(rejected.statusCode, 400, rejected.body);
    const accepted = await app.inject({
      method: "POST",
      url: "/v1/fragments",
      payload: { content: "the corrected body" },
      ...key("k-retry"),
    });
    assert.equal(accepted.statusCode, 201, accepted.body);
    assert.equal(accepted.headers["idempotency-replayed"], undefined);
    const empty = await app.inject({
      method: "POST",
      url: "/v1/fragments",
      payload: { content: "empty key" },
      ...key("   "),
    });
    assert.equal(empty.statusCode, 400, empty.body);
    assert.equal((empty.json() as Err).error.code, "INVALID_IDEMPOTENCY_KEY");
    assert.equal(store.counts().fragments, 1);
  } finally {
    await app.close();
  }
});

// Review follow-ups at 730e671: B1 (a key is scoped to one route), B2 (a
// concurrent retry must not develop a second idea), N1 (key order in the body
// is not part of the request identity).
test("B1: the same key on a second route is a second key", async () => {
  const store = new Store(":memory:");
  const app = buildServer({ store });
  try {
    const fragment = await app.inject({
      method: "POST",
      url: "/v1/fragments",
      payload: { content: "one key, two routes" },
      ...key("shared-key"),
    });
    assert.equal(fragment.statusCode, 201, fragment.body);
    const idea = await app.inject({
      method: "POST",
      url: "/v1/ideas",
      payload: { fragment_id: (fragment.json() as { id: string }).id },
      ...key("shared-key"),
    });
    assert.equal(idea.statusCode, 201, idea.body);
    assert.equal(idea.headers["idempotency-replayed"], undefined);
    assert.equal(store.counts().fragments, 1);
    assert.equal(store.counts().ideas, 1);

    // The scoping is per route, not a one-shot: the fragment retry still replays.
    const again = await app.inject({
      method: "POST",
      url: "/v1/fragments",
      payload: { content: "one key, two routes" },
      ...key("shared-key"),
    });
    assert.equal(again.statusCode, 201);
    assert.equal(again.headers["idempotency-replayed"], "true");
    assert.equal(store.counts().fragments, 1);
  } finally {
    await app.close();
  }
});

test("B2: a concurrent idea POST under one key develops one idea", async () => {
  const store = new Store(":memory:");
  let entered: (() => void) | undefined;
  const reached = new Promise<void>((resolve) => {
    entered = resolve;
  });
  // A fixed delay rather than a test-held gate: the second request must be able
  // to finish while the first is still inside develop, or the test hangs on the
  // un-fixed code instead of failing.
  let open: (() => void) | undefined;
  const gate = new Promise<void>((resolve) => {
    open = resolve;
  });
  setTimeout(() => open?.(), 150);
  const base = new TemplateReconstructor();
  const app = buildServer({
    store,
    reconstructor: {
      async reconstruct(input) {
        entered?.();
        await gate;
        return base.reconstruct(input);
      },
    },
  });
  try {
    const fragment = await app.inject({
      method: "POST",
      url: "/v1/fragments",
      payload: { content: "a shared key under load" },
    });
    const payload = { fragment_id: (fragment.json() as { id: string }).id };
    const first = app.inject({ method: "POST", url: "/v1/ideas", payload, ...key("race-key") });
    await reached; // the first request now holds the key and is inside develop
    const second = await app.inject({
      method: "POST",
      url: "/v1/ideas",
      payload,
      ...key("race-key"),
    });
    assert.equal(second.statusCode, 409, second.body);
    assert.equal((second.json() as Err).error.code, "IDEMPOTENCY_IN_PROGRESS");
    assert.equal(second.headers["retry-after"], "1");
    const settled = await first;
    assert.equal(settled.statusCode, 201, settled.body);
    assert.equal(store.counts().ideas, 1, "one key, one idea");
    await app.inject({ method: "POST", url: "/v1/ideas", payload, ...key("race-key") });
    assert.equal(store.counts().ideas, 1);
  } finally {
    await app.close();
  }
});

test("N1: a body with the same fields in another order replays", async () => {
  const store = new Store(":memory:");
  const app = buildServer({ store });
  try {
    const first = await app.inject({
      method: "POST",
      url: "/v1/fragments",
      headers: { "content-type": "application/json", "idempotency-key": "order-key" },
      payload: '{"content":"canonical json","privacy":"team"}',
    });
    assert.equal(first.statusCode, 201, first.body);
    const second = await app.inject({
      method: "POST",
      url: "/v1/fragments",
      headers: { "content-type": "application/json", "idempotency-key": "order-key" },
      payload: '{"privacy":"team","content":"canonical json"}',
    });
    assert.equal(second.statusCode, 201, second.body);
    assert.equal(second.headers["idempotency-replayed"], "true");
    assert.equal((second.json() as { id: string }).id, (first.json() as { id: string }).id);
    assert.equal(store.counts().fragments, 1);
  } finally {
    await app.close();
  }
});
