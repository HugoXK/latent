import test from "node:test";
import assert from "node:assert/strict";
import { buildServer } from "../src/index.js";
import { resolveLogLevel } from "../src/logging.js";
import { Store } from "@latent/store";

function collector(): { sink: { write(chunk: string): void }; text(): string } {
  let buffer = "";
  return {
    sink: { write: (chunk: string) => { buffer += chunk; } },
    text: () => buffer,
  };
}

test("LATENT_LOG_LEVEL rejects a value it does not know", () => {
  assert.equal(resolveLogLevel(undefined), "info");
  assert.equal(resolveLogLevel(""), "info");
  assert.equal(resolveLogLevel("warn"), "warn");
  assert.throws(() => resolveLogLevel("verbose"), /LATENT_LOG_LEVEL must be one of/);
  // A typo must fail the process at startup, not be ignored until someone
  // wonders why nothing is in the log.
  const previous = process.env.LATENT_LOG_LEVEL;
  process.env.LATENT_LOG_LEVEL = "verbose";
  try {
    assert.throws(() => buildServer({ auth: "off", store: new Store(":memory:") }), /received "verbose"/);
  } finally {
    if (previous === undefined) delete process.env.LATENT_LOG_LEVEL;
    else process.env.LATENT_LOG_LEVEL = previous;
  }
});

test("a fragment body, an API key and a bearer token never reach the log", async () => {
  const previous = process.env.LATENT_LOG_LEVEL;
  process.env.LATENT_LOG_LEVEL = "debug";
  const { sink, text } = collector();
  const app = buildServer({ auth: "off", store: new Store(":memory:"), logger: true, logStream: sink });
  try {
    const res = await app.inject({
      method: "POST",
      url: "/v1/fragments",
      headers: { authorization: "Bearer SECRET-TOKEN-7712", "x-api-key": "SECRET-KEY-4410" },
      payload: { content: "SECRET-FRAGMENT-BODY-9f2c" },
    });
    assert.equal(res.statusCode, 201);
    // A caller cannot make the server log the body: whatever the route does,
    // the test asks pino directly with the same fields.
    app.log.info(
      {
        content: "SECRET-FRAGMENT-BODY-9f2c",
        apiKey: "SECRET-KEY-4410",
        headers: { authorization: "Bearer SECRET-TOKEN-7712" },
      },
      "redaction probe",
    );
  } finally {
    await app.close();
    if (previous === undefined) delete process.env.LATENT_LOG_LEVEL;
    else process.env.LATENT_LOG_LEVEL = previous;
  }
  const log = text();
  assert.ok(log.includes("redaction probe"), "the probe must actually be written");
  for (const secret of ["SECRET-FRAGMENT-BODY-9f2c", "SECRET-KEY-4410", "SECRET-TOKEN-7712"]) {
    assert.equal(log.includes(secret), false, `log leaked ${secret}`);
  }
  assert.ok(log.includes("[Redacted]"), "redacted fields are marked, not dropped silently");
});

test("the level filters what is written", async () => {
  const previous = process.env.LATENT_LOG_LEVEL;
  process.env.LATENT_LOG_LEVEL = "warn";
  const { sink, text } = collector();
  const app = buildServer({ auth: "off", store: new Store(":memory:"), logger: true, logStream: sink });
  try {
    app.log.info({ quiet: true }, "info-line");
    app.log.warn({ loud: true }, "warn-line");
  } finally {
    await app.close();
    if (previous === undefined) delete process.env.LATENT_LOG_LEVEL;
    else process.env.LATENT_LOG_LEVEL = previous;
  }
  const log = text();
  assert.equal(log.includes("info-line"), false);
  assert.ok(log.includes("warn-line"));
});
