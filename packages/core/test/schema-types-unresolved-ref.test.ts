import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { renderSchemaTypes } from "../../../scripts/generate-schema-types.js";

// Regression pin for ADR 0021: an unresolvable `$ref` used to render as
// `unknown`, so a typo in a schema produced a type that accepted anything. The
// generator takes its schema directory as an argument so this can run against a
// throwaway directory instead of `data/schemas`.
function assertRenderThrows(schema: unknown, fragment: string): void {
  const dir = mkdtempSync(join(tmpdir(), "latent-schema-"));
  try {
    writeFileSync(join(dir, "probe.schema.json"), JSON.stringify(schema));
    assert.throws(
      () => renderSchemaTypes(dir),
      (error: unknown) => {
        assert.ok(error instanceof Error);
        assert.ok(
          error.message.includes(fragment),
          `expected the message to include ${JSON.stringify(fragment)}, got ${JSON.stringify(error.message)}`,
        );
        return true;
      },
    );
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

test("an unresolved local $defs reference fails the render", () => {
  assertRenderThrows(
    {
      $id: "https://latent.dev/schemas/probe-local-ref.schema.json",
      title: "ProbeLocalRef",
      type: "object",
      properties: { probe: { $ref: "#/$defs/doesNotExist" } },
    },
    'unresolved $ref "#/$defs/doesNotExist": no `$defs.doesNotExist` in this schema',
  );
});

test("an unresolved cross-schema $ref fails the render", () => {
  assertRenderThrows(
    {
      $id: "https://latent.dev/schemas/probe-external-ref.schema.json",
      title: "ProbeExternalRef",
      type: "object",
      properties: {
        probe: {
          $ref: "https://latent.dev/schemas/does-not-exist.schema.json",
        },
      },
    },
    'unresolved $ref "https://latent.dev/schemas/does-not-exist.schema.json": no schema in data/schemas declares that `$id`',
  );
});
