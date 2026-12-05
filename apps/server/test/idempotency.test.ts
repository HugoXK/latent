import test from "node:test";
import assert from "node:assert/strict";
import { buildServer } from "../src/index.js";
import { Store } from "@latent/store";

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
