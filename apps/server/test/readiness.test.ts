import test from "node:test";
import assert from "node:assert/strict";
import { buildServer } from "../src/index.js";
import { Store } from "@latent/store";

/**
 * #170 AC3 — the public group is limited per client address; `/v1/*` is not.
 * #170 AC4 — `/readyz` answers from a one-second cache and 503s on a dead store.
 */
type Err = { error: { code: string } };
const PUBLIC = ["/healthz", "/readyz", "/", "/ui", "/assets/style.css"];

function throwingCounts(store: Store): Store {
  return new Proxy(store, {
    get(target, property, receiver) {
      if (property === "counts") return () => { throw new Error("database is locked"); };
      return Reflect.get(target, property, receiver) as unknown;
    },
  });
}

function countingStore(store: Store, onCount: () => void): Store {
  return new Proxy(store, {
    get(target, property, receiver) {
      if (property === "counts") return () => { onCount(); return store.counts(); };
      return Reflect.get(target, property, receiver) as unknown;
    },
  });
}

test("public routes take 60 requests per minute, then 429 with Retry-After", async () => {
  const app = buildServer({ store: new Store(":memory:") });
  try {
    for (let index = 0; index < 60; index += 1) {
      const res = await app.inject({ method: "GET", url: "/healthz" });
      assert.equal(res.statusCode, 200, `request ${index}: ${res.body}`);
    }
    const limited = await app.inject({ method: "GET", url: "/healthz" });
    assert.equal(limited.statusCode, 429, limited.body);
    assert.equal((limited.json() as Err).error.code, "RATE_LIMITED");
    const retryAfter = Number(limited.headers["retry-after"]);
    assert.ok(Number.isInteger(retryAfter) && retryAfter > 0 && retryAfter <= 60);
  } finally {
    await app.close();
  }
});

test("the limiter covers the whole public group, resets after a minute, and spares /v1", async () => {
  let now = 0;
  const app = buildServer({ store: new Store(":memory:"), now: () => now });
  try {
    for (let index = 0; index < 60; index += 1) {
      const url = PUBLIC[index % PUBLIC.length] as string;
      const res = await app.inject({ method: "GET", url });
      assert.equal(res.statusCode, 200, `${url} #${index}: ${res.body}`);
    }
    for (const url of PUBLIC) {
      assert.equal((await app.inject({ method: "GET", url })).statusCode, 429, url);
    }
    now = 1_000;
    assert.equal((await app.inject({ method: "GET", url: "/healthz" })).statusCode, 429);
    now = 60_001;
    assert.equal((await app.inject({ method: "GET", url: "/healthz" })).statusCode, 200);
    for (let index = 0; index < 70; index += 1) {
      const res = await app.inject({ method: "GET", url: "/v1/fragments" });
      assert.equal(res.statusCode, 200, `v1 request ${index}: ${res.body}`);
    }
  } finally {
    await app.close();
  }
});

test("readyz is 200 from a count, and 503 NOT_READY when the store throws", async () => {
  const app = buildServer({ store: new Store(":memory:") });
  const broken = buildServer({ store: throwingCounts(new Store(":memory:")) });
  try {
    const first = await app.inject({ method: "GET", url: "/readyz" });
    assert.equal(first.statusCode, 200, first.body);
    assert.equal((first.json() as { status: string }).status, "ok");
    const down = await broken.inject({ method: "GET", url: "/readyz" });
    assert.equal(down.statusCode, 503, down.body);
    assert.equal((down.json() as Err).error.code, "NOT_READY");
  } finally {
    await app.close();
    await broken.close();
  }
});

test("the readiness count runs at most once per second", async () => {
  let counts = 0;
  let now = 0;
  const app = buildServer({
    store: countingStore(new Store(":memory:"), () => { counts += 1; }),
    now: () => now,
  });
  try {
    for (let index = 0; index < 5; index += 1) {
      assert.equal((await app.inject({ method: "GET", url: "/readyz" })).statusCode, 200);
    }
    assert.equal(counts, 1, "five requests inside one second are one count");
    now = 999;
    assert.equal((await app.inject({ method: "GET", url: "/readyz" })).statusCode, 200);
    assert.equal(counts, 1, "the cache still holds at 999 ms");
    now = 1_000;
    assert.equal((await app.inject({ method: "GET", url: "/readyz" })).statusCode, 200);
    assert.equal(counts, 2, "the cache expires at 1 s");
  } finally {
    await app.close();
  }
});
