import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { DatabaseSync } from "node:sqlite";
import { Store } from "../../store/src/index.js";
import { SchemaValidationError, assertValid } from "../src/index.js";
import type { Idea } from "../src/index.js";

function fixture(path: string): unknown {
  return JSON.parse(
    readFileSync(
      fileURLToPath(new URL(`../../../data/fixtures/${path}`, import.meta.url)),
      "utf8",
    ),
  ) as unknown;
}

function refusal(value: unknown): SchemaValidationError {
  try {
    assertValid("idea", value);
  } catch (error) {
    if (error instanceof SchemaValidationError) return error;
    throw error;
  }
  assert.fail("the row must be refused by the schema");
}

test("viable and briefed rows require promotion; other statuses must not carry it", () => {
  for (const status of ["viable", "briefed"] as const) {
    const row = { ...(fixture("idea/valid.json") as Idea), status };
    const error = refusal(row);
    const required = error.errors.find((issue) => issue.keyword === "required");
    assert.ok(required, JSON.stringify(error.errors));
    assert.equal(required.params.missingProperty, "promotion");
    assert.equal(required.schemaPath, "#/allOf/0/then/required");
  }

  const stray = {
    ...(fixture("idea/valid-promoted.json") as Idea),
    status: "verifying" as const,
  };
  const error = refusal(stray);
  assert.ok(
    error.errors.some((issue) =>
      issue.schemaPath.includes("/allOf/0/else/properties/promotion"),
    ),
    JSON.stringify(error.errors),
  );
});

test("a promotion with empty gate_ids is refused by minItems", () => {
  const promoted = fixture("idea/valid-promoted.json") as Idea;
  assert.ok(promoted.promotion);
  const empty = {
    ...promoted,
    promotion: { ...promoted.promotion, gate_ids: [] },
  };
  const error = refusal(empty);
  const minItems = error.errors.find((issue) => issue.keyword === "minItems");
  assert.ok(minItems, JSON.stringify(error.errors));
  assert.equal(minItems.instancePath, "/promotion/gate_ids");
  assert.equal(minItems.schemaPath, "#/properties/gate_ids/minItems");
});

test("promoted and waived fixtures validate; a bare viable is refused", () => {
  assert.doesNotThrow(() =>
    assertValid("idea", fixture("idea/valid-promoted.json")),
  );
  assert.doesNotThrow(() =>
    assertValid("idea", fixture("idea/valid-waiver-promoted.json")),
  );
  const error = refusal(fixture("idea/invalid-viable-without-promotion.json"));
  assert.ok(
    error.errors.some(
      (issue) =>
        issue.keyword === "required" &&
        issue.params.missingProperty === "promotion",
    ),
  );
});

test("legacy viable rows stay readable while a new bare viable is refused", () => {
  const dir = mkdtempSync(join(tmpdir(), "latent-158c-"));
  const path = join(dir, "latent.sqlite");
  const store = new Store(path);
  try {
    const legacy = fixture("migration/158-legacy-viable.json") as Idea;
    const raw = new DatabaseSync(path);
    try {
      raw
        .prepare(
          "INSERT INTO ideas (id, status, version, data, owner_id) VALUES (?, ?, ?, ?, ?)",
        )
        .run(legacy.id, legacy.status, legacy.version, JSON.stringify(legacy), "local");
      raw
        .prepare("INSERT INTO idea_versions (idea_id, version, data) VALUES (?, ?, ?)")
        .run(legacy.id, legacy.version, JSON.stringify(legacy));
    } finally {
      raw.close();
    }

    assert.deepEqual(store.getIdea(legacy.id, "local"), legacy);
    const freshId = "idea_legacy002";
    assert.throws(
      () => store.putIdea({ ...legacy, id: freshId }, "local"),
      (error: unknown) =>
        error instanceof SchemaValidationError &&
        error.errors.some(
          (issue) =>
            issue.keyword === "required" &&
            issue.params.missingProperty === "promotion",
        ),
    );
    assert.equal(store.getIdea(freshId, "local"), null);
  } finally {
    store.close();
    rmSync(dir, { recursive: true, force: true });
  }
});
