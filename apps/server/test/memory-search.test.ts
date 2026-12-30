import test from "node:test";
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import type { FastifyInstance } from "fastify";
import { buildServer } from "../src/index.js";
import { ROUTE_SCOPES } from "../src/auth.js";
import { Store } from "@latent/store";

const AT = "2026-12-30T00:00:00.000Z";
const LOCAL = "local";
const OTHER = "other-owner";
const token = (): string => randomBytes(32).toString("base64url");
const BOOTSTRAP = token();
const MEMORY_TOKEN = token();
const NO_SCOPE_TOKEN = token();
const OTHER_MEMORY_TOKEN = token();
const SPEC_PATH = fileURLToPath(new URL("../../../openapi/latent.openapi.json", import.meta.url));

type ErrorBody = { error: { code: string; details?: { parameter?: string } } };
type HitsBody = { owner_id: string; hits: Array<{ id: string }> };

function bearer(value: string): { authorization: string } {
  return { authorization: `Bearer ${value}` };
}

function fragment(store: Store, id: string, content: string, owner: string): void {
  store.putFragment({ id, captured_at: AT, kind: "text", content, privacy: "private" }, owner);
}

function idea(store: Store, id: string, title: string, owner: string): void {
  store.putIdea({
    id, version: 1, title, one_liner: `${title} one-liner`, status: "developed",
    hypotheses: [{ id: "hyp_00000001", variant: "conservative", statement: "A reporter.", confidence: 0.4, confidence_basis: "C" }],
    assumptions: [], claims: [], schema_version: "1.0.0",
  }, owner);
}

function seeded(): Store {
  const store = new Store(":memory:");
  for (const [owner, suffix] of [
    [LOCAL, "local"],
    [OTHER, "other"],
  ] as const) {
    fragment(store, `frg_arsenic${suffix}`, `arsenic biosensor ${suffix} fragment`, owner);
    idea(store, `idea_arsenic${suffix}`, `arsenic biosensor ${suffix} idea`, owner);
  }
  for (let i = 0; i < 25; i += 1) {
    fragment(
      store,
      `frg_limitprobe${String(i).padStart(2, "0")}`,
      `limit probe ${i}`,
      LOCAL,
    );
  }
  return store;
}

function memoryApp(store: Store): FastifyInstance {
  for (const [id, ownerId, scopes, value] of [
    ["prn_memory", LOCAL, ["memory:read"], MEMORY_TOKEN],
    ["prn_no_memory", LOCAL, ["fragments:read"], NO_SCOPE_TOKEN],
    ["prn_other_memory", OTHER, ["memory:read"], OTHER_MEMORY_TOKEN],
  ] as const) {
    store.putPrincipal({ id, kind: "agent", ownerId, scopes: [...scopes], createdAt: AT });
    store.putToken({ principalId: id, token: value, at: AT });
  }
  return buildServer({ auth: { token: BOOTSTRAP, ownerId: LOCAL }, store });
}

test("GET /v1/memory/search returns the caller's hits and applies the limit", async () => {
  const store = seeded();
  const app = buildServer({ auth: "off", store });
  try {
    const res = await app.inject({ method: "GET", url: "/v1/memory/search?q=arsenic" });
    assert.equal(res.statusCode, 200, res.body);
    assert.deepEqual(res.json(), {
      owner_id: LOCAL,
      hits: [
        { type: "fragment", id: "frg_arseniclocal", label: "arsenic biosensor local fragment" },
        { type: "idea", id: "idea_arseniclocal", label: "arsenic biosensor local idea" },
      ],
    });

    const defaults = await app.inject({ method: "GET", url: "/v1/memory/search?q=limit" });
    assert.equal(defaults.statusCode, 200, defaults.body);
    assert.equal((defaults.json() as { hits: unknown[] }).hits.length, 20);

    const one = await app.inject({ method: "GET", url: "/v1/memory/search?q=limit&limit=1" });
    assert.equal(one.statusCode, 200, one.body);
    assert.equal((one.json() as { hits: unknown[] }).hits.length, 1);

    const max = await app.inject({ method: "GET", url: "/v1/memory/search?q=limit&limit=100" });
    assert.equal(max.statusCode, 200, max.body);
    assert.equal((max.json() as { hits: unknown[] }).hits.length, 25);
  } finally {
    await app.close();
    store.close();
  }
});

test("GET /v1/memory/search refuses a missing or blank q and an invalid limit", async () => {
  const store = seeded();
  const app = buildServer({ auth: "off", store });
  try {
    for (const url of ["/v1/memory/search", "/v1/memory/search?q=", "/v1/memory/search?q=%20%20"]) {
      const res = await app.inject({ method: "GET", url });
      assert.equal(res.statusCode, 400, url);
      const body = res.json() as ErrorBody;
      assert.equal(body.error.code, "INVALID_QUERY");
      assert.equal(body.error.details?.parameter, "q");
    }

    for (const value of ["0", "101", "abc", "2.5", ""]) {
      const res = await app.inject({ method: "GET", url: `/v1/memory/search?q=arsenic&limit=${value}` });
      assert.equal(res.statusCode, 400, value);
      const body = res.json() as ErrorBody;
      assert.equal(body.error.code, "INVALID_QUERY");
      assert.equal(body.error.details?.parameter, "limit");
    }
  } finally {
    await app.close();
    store.close();
  }
});

test("memory search requires memory:read and returns only the token owner's hits", async () => {
  const store = seeded();
  const app = memoryApp(store);
  const url = "/v1/memory/search?q=arsenic";
  try {
    const anonymous = await app.inject({ method: "GET", url });
    assert.equal(anonymous.statusCode, 401);
    assert.equal((anonymous.json() as ErrorBody).error.code, "AUTH_REQUIRED");

    const denied = await app.inject({ method: "GET", url, headers: bearer(NO_SCOPE_TOKEN) });
    assert.equal(denied.statusCode, 403);
    assert.equal((denied.json() as ErrorBody).error.code, "SCOPE_DENIED");

    const local = await app.inject({ method: "GET", url, headers: bearer(MEMORY_TOKEN) });
    assert.equal(local.statusCode, 200, local.body);
    const localBody = local.json() as HitsBody;
    assert.equal(localBody.owner_id, LOCAL);
    assert.deepEqual(
      localBody.hits.map((hit) => hit.id),
      ["frg_arseniclocal", "idea_arseniclocal"],
    );

    const other = await app.inject({ method: "GET", url, headers: bearer(OTHER_MEMORY_TOKEN) });
    assert.equal(other.statusCode, 200, other.body);
    const otherBody = other.json() as HitsBody;
    assert.equal(otherBody.owner_id, OTHER);
    assert.deepEqual(
      otherBody.hits.map((hit) => hit.id),
      ["frg_arsenicother", "idea_arsenicother"],
    );
  } finally {
    await app.close();
    store.close();
  }
});

test("memory search is registered in the scope table and OpenAPI", () => {
  assert.equal(ROUTE_SCOPES["GET /v1/memory/search"], "memory:read");
  const document = JSON.parse(readFileSync(SPEC_PATH, "utf8")) as {
    paths: Record<
      string,
      { get?: { "x-latent-scope"?: string; parameters?: Array<{ name?: string }> } }
    >;
  };
  const operation = document.paths["/v1/memory/search"]?.get;
  assert.ok(operation, "GET /v1/memory/search must be in the OpenAPI document");
  assert.equal(operation["x-latent-scope"], "memory:read");
  assert.deepEqual(
    operation.parameters?.map((parameter) => parameter.name),
    ["q", "limit"],
  );
});
