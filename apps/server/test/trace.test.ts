import test from "node:test";
import assert from "node:assert/strict";
import { buildServer } from "../src/index.js";
import { traceIdFrom } from "../src/trace.js";
import { Store } from "@latent/store";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

async function develop(
  app: ReturnType<typeof buildServer>,
  fragmentId: string,
  requestId?: string,
) {
  return app.inject({
    method: "POST",
    url: "/v1/ideas",
    payload: { fragment_id: fragmentId },
    headers: requestId === undefined ? {} : { "x-request-id": requestId },
  });
}

test("one develop writes every event under the request's trace id", async () => {
  const store = new Store(":memory:");
  const app = buildServer({ store });
  try {
    const captured = await app.inject({
      method: "POST",
      url: "/v1/fragments",
      payload: { content: "A promoter that responds to caffeine." },
      headers: { "x-request-id": "req-trace-0001" },
    });
    const fragmentId = (captured.json() as { id: string }).id;
    const res = await develop(app, fragmentId, "req-trace-0001");
    assert.equal(res.statusCode, 201);
    assert.equal(res.headers["x-request-id"], "req-trace-0001");
    const ideaId = (res.json() as { idea: { id: string } }).idea.id;

    const events = store.listEvents(ideaId);
    assert.ok(events.length > 0, "develop must write ledger events");
    for (const event of events) {
      assert.equal(
        (event.data as { trace_id?: string }).trace_id,
        "req-trace-0001",
        `event ${event.type} lost the trace id`,
      );
    }
  } finally {
    await app.close();
  }
});

test("a second request carries a different trace, and a bad header is replaced", async () => {
  const store = new Store(":memory:");
  const app = buildServer({ store });
  try {
    const first = await app.inject({
      method: "POST",
      url: "/v1/fragments",
      payload: { content: "First fragment." },
    });
    const second = await app.inject({
      method: "POST",
      url: "/v1/fragments",
      payload: { content: "Second fragment." },
    });
    const a = await develop(app, (first.json() as { id: string }).id, "req-aaaa-0001");
    const b = await develop(app, (second.json() as { id: string }).id, "req-bbbb-0002");
    const traceOf = (ideaId: string): unknown =>
      (store.listEvents(ideaId)[0]?.data as { trace_id?: unknown } | undefined)?.trace_id;
    assert.equal(traceOf((a.json() as { idea: { id: string } }).idea.id), "req-aaaa-0001");
    assert.equal(traceOf((b.json() as { idea: { id: string } }).idea.id), "req-bbbb-0002");

    // A generated id is fine; a header with spaces or a newline is not echoed,
    // or a log line could be forged from the client's side.
    assert.match(traceIdFrom(undefined), UUID);
    const forged = traceIdFrom("bad id with spaces");
    assert.match(forged, UUID);
    assert.notEqual(forged, "bad id with spaces");
  } finally {
    await app.close();
  }
});
