import test from "node:test";
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { buildServer } from "../src/index.js";
import { Store } from "@latent/store";

/**
 * `#665` AC1 — the console asks what produced a reading.
 *
 * The page used to show template prose and hard-coded confidence values with no
 * way to tell them from model output. `/v1/runtime` is the read-only fact the
 * notice and the badge are built from: it must name the engine, say whether the
 * output is scaffolding, and never expose a provider credential.
 */

test("runtime names the template engine and marks its output as scaffolding", async () => {
  const app = buildServer({ auth: "off", store: new Store(":memory:") });
  try {
    const res = await app.inject({ method: "GET", url: "/v1/runtime" });
    assert.equal(res.statusCode, 200);
    const body = res.json();
    assert.equal(body.engine.mode, "template");
    assert.equal(body.engine.scaffolding, true);
    assert.equal(body.engine.replay, false);
    assert.equal(body.engine.model, null);
    assert.equal(body.auth.mode, "off");
  } finally {
    await app.close();
  }
});

test("runtime reports the configured model name and no credential", async () => {
  const app = buildServer({
    auth: "off",
    store: new Store(":memory:"),
    modelProvider: "model",
    modelName: "local-model-7b",
  });
  try {
    const res = await app.inject({ method: "GET", url: "/v1/runtime" });
    assert.equal(res.statusCode, 200);
    const body = res.json();
    assert.equal(body.engine.mode, "model");
    assert.equal(body.engine.scaffolding, false);
    assert.equal(body.engine.replay, false);
    assert.equal(body.engine.model, "local-model-7b");
    // A key or a base URL in this body would be a credential leak: the route is
    // a public read behind the same bearer boundary as the rest of `/v1`.
    assert.equal(JSON.stringify(body).includes("api_key"), false);
    assert.equal(JSON.stringify(body).includes("base_url"), false);
  } finally {
    await app.close();
  }
});

test("runtime reports a replay model as replay and as scaffolding", async () => {
  const app = buildServer({
    auth: "off",
    store: new Store(":memory:"),
    modelProvider: "model",
    modelName: "local-model-7b",
    modelReplay: true,
  });
  try {
    const res = await app.inject({ method: "GET", url: "/v1/runtime" });
    assert.equal(res.statusCode, 200);
    const body = res.json();
    assert.equal(body.engine.mode, "model");
    assert.equal(body.engine.replay, true);
    assert.equal(body.engine.scaffolding, true);
    assert.equal(body.engine.model, "local-model-7b");
  } finally {
    await app.close();
  }
});

test("runtime names the replay model when no model name is configured", async () => {
  const app = buildServer({
    auth: "off",
    store: new Store(":memory:"),
    modelProvider: "model",
    modelReplay: true,
  });
  try {
    const res = await app.inject({ method: "GET", url: "/v1/runtime" });
    assert.equal(res.statusCode, 200);
    const body = res.json();
    assert.equal(body.engine.mode, "model");
    assert.equal(body.engine.replay, true);
    assert.equal(body.engine.scaffolding, true);
    // The replay reconstructor uses this name when LATENT_MODEL_NAME is unset.
    assert.equal(body.engine.model, "replay-model");
  } finally {
    await app.close();
  }
});

test("runtime marks an injected reconstructor as custom", async () => {
  const app = buildServer({
    auth: "off",
    store: new Store(":memory:"),
    reconstructor: {
      async reconstruct() {
        throw new Error("not called by a read");
      },
    },
  });
  try {
    const res = await app.inject({ method: "GET", url: "/v1/runtime" });
    assert.equal(res.statusCode, 200);
    const body = res.json();
    assert.equal(body.engine.mode, "custom");
    assert.equal(body.engine.scaffolding, false);
    assert.equal(body.engine.model, null);
  } finally {
    await app.close();
  }
});

test("runtime is behind the bearer boundary", async () => {
  const token = randomBytes(32).toString("base64url");
  const app = buildServer({ auth: { token }, store: new Store(":memory:") });
  try {
    const refused = await app.inject({ method: "GET", url: "/v1/runtime" });
    assert.equal(refused.statusCode, 401);
    const served = await app.inject({
      method: "GET",
      url: "/v1/runtime",
      headers: { authorization: `Bearer ${token}` },
    });
    assert.equal(served.statusCode, 200);
    assert.equal(served.json().auth.mode, "token");
  } finally {
    await app.close();
  }
});
