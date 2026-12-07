import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { buildServer } from "../src/index.js";
import { Store } from "@latent/store";

const ROOT_PACKAGE = fileURLToPath(new URL("../../../package.json", import.meta.url));

// #345: the served version must come from the shipped package, not from a
// literal in the server. A literal equals `package.json` only until the next
// bump, and then this test is red — which is the point.
test("/healthz serves the version the root package ships", async () => {
  const app = buildServer({ auth: "off", store: new Store(":memory:") });
  try {
    const res = await app.inject({ method: "GET", url: "/healthz" });
    assert.equal(res.statusCode, 200);
    const expected = JSON.parse(readFileSync(ROOT_PACKAGE, "utf8")).version as string;
    assert.equal((res.json() as { version: string }).version, expected);
  } finally {
    await app.close();
  }
});
