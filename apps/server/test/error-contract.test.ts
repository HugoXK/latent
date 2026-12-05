import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { buildServer } from "../src/index.js";
import { Store } from "@latent/store";

/**
 * `#169` AC1 — every way a request can be wrong leaves through one table, and the
 * caller can tell the cases apart without reading prose.
 *
 * Fastify's defaults are already close (400 for bad JSON, 415 for the wrong
 * content type, 413 past the body limit) but they carry Fastify's own codes, and
 * an unexpected exception currently echoes its message to the caller. A caller
 * that retries on `INTERNAL` must not receive the store's internals, and a caller
 * that mis-shaped a field must be told which field.
 */

function app() {
  return buildServer({ store: new Store(":memory:") });
}

async function post(payload: string, contentType = "application/json") {
  return app().inject({
    method: "POST",
    url: "/v1/fragments",
    payload,
    headers: { "content-type": contentType },
  });
}

test("a body that is not JSON is MALFORMED_JSON", async () => {
  const res = await post('{"kind": "text", ');
  assert.equal(res.statusCode, 400);
  assert.equal((res.json() as { error: { code: string } }).error.code, "MALFORMED_JSON");
});

test("the wrong content type is UNSUPPORTED_MEDIA_TYPE", async () => {
  const res = await post("kind=text", "application/x-www-form-urlencoded");
  assert.equal(res.statusCode, 415);
  assert.equal(
    (res.json() as { error: { code: string } }).error.code,
    "UNSUPPORTED_MEDIA_TYPE",
  );
});

test("a body past the limit is PAYLOAD_TOO_LARGE, not a dropped connection", async () => {
  const giant = JSON.stringify({ kind: "text", content: "x".repeat(2 * 1024 * 1024) });
  const res = await post(giant);
  assert.equal(res.statusCode, 413);
  assert.equal(
    (res.json() as { error: { code: string } }).error.code,
    "PAYLOAD_TOO_LARGE",
  );
});

test("a field that fails its schema names the field", async () => {
  const res = await post(JSON.stringify({ kind: "text" }));
  assert.equal(res.statusCode, 400);
  const body = res.json() as { error: { code: string; details?: unknown } };
  assert.equal(body.error.code, "INVALID_INPUT");
  assert.match(JSON.stringify(body.error.details), /content/);
});

test("an unexpected exception is INTERNAL and does not echo its message", async () => {
  const store = new Store(":memory:");
  store.putFragment = () => {
    throw new Error("SQLITE_BUSY: /home/someone/data/runtime/latent.sqlite");
  };
  const server = buildServer({ store });
  const res = await server.inject({
    method: "POST",
    url: "/v1/fragments",
    payload: { kind: "text", content: "arsenic in soil" },
  });
  assert.equal(res.statusCode, 500);
  const body = res.json() as { error: { code: string; message: string } };
  assert.equal(body.error.code, "INTERNAL");
  assert.ok(!JSON.stringify(body).includes("SQLITE_BUSY"));
  assert.ok(!JSON.stringify(body).includes("/home/someone"));
});

test("every POST route declares a body schema", async () => {
  // #169 AC2 read as a ratio, not a promise: a new POST route without a schema
  // fails here, and so does deleting a schema to make a red test green.
  const source = readFileSync(new URL("../src/index.ts", import.meta.url), "utf8");
  const routes = source.match(/app\.post\(/g)?.length ?? 0;
  const schemas = source.match(/schema: \{/g)?.length ?? 0;
  assert.ok(routes > 0, "no POST routes found; the probe itself is broken");
  assert.ok(schemas >= routes, `${schemas} body schemas declared for ${routes} POST routes`);
});
