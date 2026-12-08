import test from "node:test";
import assert from "node:assert/strict";
import { buildServer } from "../src/index.js";
import { Store } from "@latent/store";

/**
 * `#551` — a gate decision whose `reason` is not a string is a bad request, not a
 * server fault.
 *
 * The route forwarded whatever JSON arrived (`reason: body?.reason ?? null`), and
 * the engine's waiver branch calls `reason.trim()` (`packages/core/src/gates.ts:64`).
 * A number, boolean, array or object therefore raised `TypeError: reason.trim is
 * not a function`, which is neither a `GateError` nor a `SchemaValidationError`,
 * so it reached `classifyError` and the caller was told `500 INTERNAL`. The
 * sibling `promote()` path was hardened in #545; this route keeps its own shape,
 * refusing before `service.decideGate` so no gate row is written and no
 * `gate.decided` event is appended.
 *
 * `reason: ""` is deliberately not this guard's business: a waiver with an empty
 * reason is `400 APPROVAL_REQUIRED` (`docs/api.md`, ADR 0064 §3), and the last
 * test here pins that the new type check does not swallow it.
 */

type App = ReturnType<typeof buildServer>;

const TYPES: Array<[string, unknown]> = [
  ["a number", 42],
  ["a boolean", true],
  ["an array", []],
  ["an object", {}],
];

const STATUSES = ["waive", "pass", "fail", "unknown"] as const;

async function develop(app: App): Promise<{ idea: string; gate: string }> {
  const fragment = await app.inject({
    method: "POST",
    url: "/v1/fragments",
    payload: { content: "soil biosensor for heavy metals" },
  });
  assert.equal(fragment.statusCode, 201);
  const developed = await app.inject({
    method: "POST",
    url: "/v1/ideas",
    payload: { fragment_id: fragment.json().id, vertical: "igem" },
  });
  assert.equal(developed.statusCode, 201);
  const body = developed.json() as { idea: { id: string }; gates: Array<{ id: string }> };
  const first = body.gates[0];
  assert.ok(first !== undefined, "a developed idea carries hard gates");
  return { idea: body.idea.id, gate: first.id };
}

async function decide(status: string, reason: unknown | undefined): Promise<{ code: number; error?: any }> {
  const server = buildServer({ auth: "off", store: new Store(":memory:") });
  try {
    const { idea, gate } = await develop(server);
    const response = await server.inject({
      method: "POST",
      url: `/v1/ideas/${idea}/gates/${gate}/decide`,
      payload: reason === undefined ? { status } : { status, reason },
    });
    return { code: response.statusCode, ...(response.statusCode >= 400 ? { error: response.json().error } : {}) };
  } finally {
    await server.close();
  }
}

for (const status of STATUSES) {
  for (const [label, reason] of TYPES) {
    test(`#551 ${status} with ${label} as reason is 400 INVALID_REASON`, async () => {
      const { code, error } = await decide(status, reason);
      assert.equal(code, 400, `${status} + ${label} answered ${code} ${JSON.stringify(error)}`);
      assert.equal(error.code, "INVALID_REASON");
    });
  }
}

test("#551 a waiver with an empty reason is still 400 APPROVAL_REQUIRED", async () => {
  const { code, error } = await decide("waive", "");
  assert.equal(code, 400, JSON.stringify(error));
  assert.equal(error.code, "APPROVAL_REQUIRED");
});

test("#551 an absent reason still reaches the engine", async () => {
  // The guard must not read absence as a wrong type: `{status: "pass"}` decides
  // as it did before this change.
  const { code } = await decide("pass", undefined);
  assert.equal(code, 200);
});
