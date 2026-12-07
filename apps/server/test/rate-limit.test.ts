import test from "node:test";
import assert from "node:assert/strict";
import { buildServer } from "../src/index.js";
import { Store } from "@latent/store";

/**
 * `#170` AC3 — the public routes are unauthenticated, so they are the ones a
 * loop can be pointed at. Sixty requests a minute per address, then `429` with a
 * `Retry-After` that says when to come back. `/v1/*` is not here: its budgets
 * belong to the authenticated principal in `#164`, and guessing at them here
 * would be a second, weaker policy.
 */

function app() {
  return buildServer({ auth: "off", store: new Store(":memory:") });
}

test("the sixty-first public request in a minute is refused, with a retry hint", async () => {
  const server = app();
  for (let i = 0; i < 60; i += 1) {
    const res = await server.inject({ method: "GET", url: "/healthz" });
    assert.equal(res.statusCode, 200);
  }
  const refused = await server.inject({ method: "GET", url: "/healthz" });
  assert.equal(refused.statusCode, 429);
  assert.equal((refused.json() as { error: { code: string } }).error.code, "RATE_LIMITED");
  const retry = refused.headers["retry-after"];
  assert.equal(typeof retry, "string");
  assert.ok(Number(retry) >= 1 && Number(retry) <= 60);
});

test("the budget is per address, not per server", async () => {
  const server = app();
  for (let i = 0; i < 60; i += 1) {
    await server.inject({ method: "GET", url: "/healthz", remoteAddress: "10.0.0.1" });
  }
  const other = await server.inject({
    method: "GET",
    url: "/healthz",
    remoteAddress: "10.0.0.2",
  });
  assert.equal(other.statusCode, 200);
  const same = await server.inject({
    method: "GET",
    url: "/healthz",
    remoteAddress: "10.0.0.1",
  });
  assert.equal(same.statusCode, 429);
});

test("/metrics is public and shares the sixty-a-minute budget", async () => {
  const server = app();
  for (let i = 0; i < 60; i += 1) {
    const res = await server.inject({ method: "GET", url: "/metrics" });
    assert.equal(res.statusCode, 200, `scrape ${String(i + 1)}`);
  }
  const refused = await server.inject({ method: "GET", url: "/metrics" });
  assert.equal(refused.statusCode, 429);
  assert.equal((refused.json() as { error: { code: string } }).error.code, "RATE_LIMITED");
});

test("/v1 keeps its own budgets and is not throttled here", async () => {
  const server = app();
  for (let i = 0; i < 61; i += 1) {
    const res = await server.inject({ method: "GET", url: "/v1/fragments" });
    assert.notEqual(res.statusCode, 429);
  }
});
