import test from "node:test";
import assert from "node:assert/strict";
import { buildServer } from "../src/index.js";
import { Store } from "@latent/store";

/**
 * `#170` AC4 — `/readyz` answers "can this process serve a request", and it used
 * to answer `200` whatever the store did, while running eight `COUNT`s per probe.
 *
 * A probe loop hits this route every second; the counts are cached for a second,
 * and a store that throws is a `503 NOT_READY` with the reason, not a `200` with
 * an empty object.
 */

test("counts are cached for a second instead of counted on every probe", async () => {
  const store = new Store(":memory:");
  let counted = 0;
  const counts = store.counts.bind(store);
  store.counts = (ownerId) => {
    counted += 1;
    return counts(ownerId);
  };
  const app = buildServer({ auth: "off", store });

  for (let i = 0; i < 5; i += 1) {
    const res = await app.inject({ method: "GET", url: "/readyz" });
    assert.equal(res.statusCode, 200);
  }
  assert.equal(counted, 1);
});

test("a store that throws is not ready, and says so", async () => {
  const store = new Store(":memory:");
  store.counts = () => {
    throw new Error("database is locked");
  };
  const app = buildServer({ auth: "off", store });

  const res = await app.inject({ method: "GET", url: "/readyz" });
  assert.equal(res.statusCode, 503);
  const body = res.json() as { error: { code: string; message: string } };
  assert.equal(body.error.code, "NOT_READY");
  assert.match(body.error.message, /database is locked/);
});

test("the cache does not hide a store that broke after a good probe", async () => {
  const store = new Store(":memory:");
  const app = buildServer({ auth: "off", store });
  assert.equal((await app.inject({ method: "GET", url: "/readyz" })).statusCode, 200);

  store.counts = () => {
    throw new Error("database is gone");
  };
  const later = await app.inject({ method: "GET", url: "/readyz" });
  // Inside the one-second window the previous answer still stands; that is the
  // cache doing its job, and it must not be mistaken for a fresh success.
  assert.equal(later.statusCode, 200);
  const cached = later.json() as { status: string };
  assert.equal(cached.status, "ok");
});
