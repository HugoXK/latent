import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { UNSUPPORTED_CONSTRUCTS, renderSchemaTypes } from "../../../scripts/generate-schema-types.js";

function dirWith(schema: unknown): string {
  const dir = mkdtempSync(join(tmpdir(), "latent-schema-construct-"));
  writeFileSync(join(dir, "probe.schema.json"), JSON.stringify(schema));
  return dir;
}

test("a oneOf schema is rejected instead of rendered", () => {
  const dir = dirWith({ title: "Probe", type: "object", oneOf: [{ type: "string" }] });
  assert.throws(
    () => renderSchemaTypes(dir),
    /unsupported schema construct: oneOf; extend scripts\/generate-schema-types\.ts/,
  );
});

test("the closed construct set is one exported constant, and the generator rejects each member", () => {
  // `#259`: the same five keys were both the type-level closure and the runtime
  // check, spelled twice. One list, so a sixth construct cannot be added to one
  // half only.
  assert.deepEqual([...UNSUPPORTED_CONSTRUCTS], ["oneOf", "anyOf", "allOf", "if", "then"]);
  for (const construct of UNSUPPORTED_CONSTRUCTS) {
    const dir = dirWith({ title: "Probe", type: "object", [construct]: [{ type: "string" }] });
    assert.throws(() => renderSchemaTypes(dir), new RegExp(`unsupported schema construct: ${construct};`));
  }
});
