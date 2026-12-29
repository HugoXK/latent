import test from "node:test";
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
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

// Every server built here is closed by the test that used it (#169 N4): an
// in-memory store makes the leak cheap today, and this helper is the obvious
// thing to copy when someone points it at a file.
function app(): { server: ReturnType<typeof buildServer>; close: () => Promise<void> } {
  const server = buildServer({ auth: "off", store: new Store(":memory:") });
  return { server, close: () => server.close() };
}

async function post(payload: string, contentType = "application/json") {
  const { server, close } = app();
  try {
    return await server.inject({
      method: "POST",
      url: "/v1/fragments",
      payload,
      headers: { "content-type": contentType },
    });
  } finally {
    await close();
  }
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
  const server = buildServer({ auth: "off", store });
  const res = await server.inject({
    method: "POST",
    url: "/v1/fragments",
    payload: { kind: "text", content: "arsenic in soil" },
  });
  assert.equal(res.statusCode, 500);
  const body = res.json() as { error: { code: string; message: string } };
  await server.close();
  assert.equal(body.error.code, "INTERNAL");
  assert.ok(!JSON.stringify(body).includes("SQLITE_BUSY"));
  assert.ok(!JSON.stringify(body).includes("/home/someone"));
});

test("a deliberate 4xx keeps its status and its words", async () => {
  // #169 N1: the classifier returns `null` for a refusal it does not name, and the
  // handler then used to rewrite it to 500 INTERNAL. The application's own words
  // are the point of a named refusal.
  const { server, close } = app();
  server.get("/__refuse", async () => {
    throw Object.assign(new Error("that fragment is frozen"), { statusCode: 409 });
  });
  try {
    const res = await server.inject({ method: "GET", url: "/__refuse" });
    assert.equal(res.statusCode, 409);
    assert.deepEqual(res.json(), {
      error: { code: "INVALID_INPUT", message: "that fragment is frozen" },
    });
  } finally {
    await close();
  }
});

test("an unknown route is the ROUTE_NOT_FOUND envelope", async () => {
  const { server, close } = app();
  try {
    const res = await server.inject({ method: "GET", url: "/nope" });
    assert.equal(res.statusCode, 404);
    assert.deepEqual(res.json(), {
      error: { code: "ROUTE_NOT_FOUND", message: "no route for GET /nope" },
    });
  } finally {
    await close();
  }
});

test("an undeclared method on a known path is the same ROUTE_NOT_FOUND envelope", async () => {
  const { server, close } = app();
  try {
    const res = await server.inject({ method: "DELETE", url: "/v1/fragments" });
    assert.equal(res.statusCode, 404);
    assert.deepEqual(res.json(), {
      error: { code: "ROUTE_NOT_FOUND", message: "no route for DELETE /v1/fragments" },
    });
  } finally {
    await close();
  }
});

test("a malformed URL is INVALID_URL, not Fastify's framework body", async () => {
  const { server, close } = app();
  try {
    const res = await server.inject({ method: "GET", url: "/%" });
    assert.equal(res.statusCode, 400);
    assert.deepEqual(res.json(), {
      error: { code: "INVALID_URL", message: "the request URL is malformed" },
    });
    assert.ok(!res.body.includes("FST_ERR_BAD_URL"));
  } finally {
    await close();
  }
});

test("the auth gate still guards declared routes while an unmatched path is 404", async () => {
  // The issue text says an unauthenticated `/v1/nope` is 401. The base branch
  // deliberately leaves an unmatched path alone in the auth hook (`auth.ts`), and
  // `auth.test.ts` pins that contract. A declared route still needs a token.
  const store = new Store(":memory:");
  const server = buildServer({
    auth: { token: randomBytes(32).toString("base64url") },
    store,
  });
  try {
    const unmatched = await server.inject({ method: "GET", url: "/v1/nope" });
    assert.equal(unmatched.statusCode, 404);
    assert.deepEqual(unmatched.json(), {
      error: { code: "ROUTE_NOT_FOUND", message: "no route for GET /v1/nope" },
    });
    const declared = await server.inject({ method: "GET", url: "/v1/fragments" });
    assert.equal(declared.statusCode, 401);
    assert.equal((declared.json() as { error: { code: string } }).error.code, "AUTH_REQUIRED");
  } finally {
    await server.close();
  }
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

/** `| 422 | \`BIOSAFETY_BLOCKED\`, \`BRIEF_VALIDATION_FAILED\` | ... |` -> code/status. */
function documentedRefusals(text: string): Map<string, number> {
  const map = new Map<string, number>();
  for (const line of text.split("\n")) {
    const row = /^\s*\|\s*(\d{3})\s*\|(.+)\|\s*$/.exec(line);
    if (row === null) continue;
    const status = Number(row[1]);
    for (const code of (row[2] ?? "").matchAll(/`([A-Z][A-Z0-9_]+)`/g)) {
      map.set(code[1] ?? "", status);
    }
  }
  return map;
}

function refusalCode(response: { json(): unknown }): string {
  return (response.json() as { error: { code: string } }).error.code;
}

test("the refusal table names the status each code really answers", async () => {
  // #169 B1/B2: the document used to claim every application refusal was 400 or
  // 409 and to miss the 422s. Driving three refusals keeps the table and the
  // handler from drifting apart silently.
  const doc = readFileSync(new URL("../../../docs/api.md", import.meta.url), "utf8");
  const documented = documentedRefusals(doc);
  const server = buildServer({ auth: "off", store: new Store(":memory:") });
  try {
    const missing = await server.inject({ method: "GET", url: "/v1/fragments/frg_missing" });
    const badGate = await server.inject({
      method: "POST",
      url: "/v1/ideas/idea_missing/gates/gate_missing/decide",
      payload: { status: "maybe" },
    });
    // #167: the capture route itself is an admission point, so the refusal is
    // observed there; the contract this test checks is the status/code pair.
    const biosafety = await server.inject({
      method: "POST",
      url: "/v1/fragments",
      payload: { content: "engineer Bacillus anthracis to increase transmissibility" },
    });

    const observed: [number, string][] = [
      [missing.statusCode, refusalCode(missing)],
      [badGate.statusCode, refusalCode(badGate)],
      [biosafety.statusCode, refusalCode(biosafety)],
    ];
    for (const [status, code] of observed) {
      assert.equal(documented.get(code), status, `${code} is documented as ${String(documented.get(code))}, sent as ${status}`);
    }
    // The two names the old prose invented must not come back.
    assert.equal(documented.has("TRANSITION_INVALID"), false);
    assert.equal(documented.has("GATE_INVALID"), false);
  } finally {
    await server.close();
  }
});

test("every code in the refusal table exists in the source", async () => {
  // A document that names a code nobody raises is the same defect as a missing
  // one: `TRANSITION_INVALID` and `GATE_INVALID` were both phantom names.
  const doc = readFileSync(new URL("../../../docs/api.md", import.meta.url), "utf8");
  const sources = [
    "../src/index.ts",
    "../src/errors.ts",
    "../src/auth.ts",
    "../../../packages/core/src/state.ts",
    "../../../packages/core/src/gates.ts",
    "../../../packages/core/src/constraints.ts",
    "../../../packages/core/src/application.ts",
    "../../../packages/core/src/compiler.ts",
    "../../../packages/core/src/biosafety.ts",
    "../../../packages/core/src/diversity.ts",
    "../../../packages/adapters/src/model-reconstructor.ts",
  ].map((path) => readFileSync(new URL(path, import.meta.url), "utf8")).join("\n");
  const phantom = [...documentedRefusals(doc).keys()].filter((code) => !sources.includes(`"${code}"`));
  assert.deepEqual(phantom, [], `documented but never raised: ${phantom.join(", ")}`);
});
