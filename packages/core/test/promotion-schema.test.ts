import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { SchemaValidationError, assertValid, transition } from "../src/index.js";
import type { Idea, Promotion } from "../src/index.js";
import { Store } from "../../store/src/index.js";

/**
 * `#158-c`: the schema is the structural enforcement point. Slice A added the
 * record and the rule; this file pins the root conditional, the legacy-read
 * boundary and the fact that the schema checks shape, not evidence.
 */

const AT = "2026-12-01T00:00:00.000Z";

function fixture(path: string): unknown {
  return JSON.parse(
    readFileSync(
      fileURLToPath(new URL(`../../../data/fixtures/${path}`, import.meta.url)),
      "utf8",
    ),
  ) as unknown;
}

function base(overrides: Partial<Idea> = {}): Idea {
  return {
    id: "idea_schema001",
    version: 2,
    title: "a biosensor",
    one_liner: "detects arsenic",
    status: "verifying",
    hypotheses: [
      {
        id: "hyp_1",
        variant: "conservative",
        statement: "the reporter works",
        confidence: 0.4,
        confidence_basis: "C",
      },
    ],
    assumptions: [],
    claims: [],
    schema_version: "1.0.0",
    ...overrides,
  };
}

const record: Promotion = {
  actor: { kind: "human", id: "local" },
  at: AT,
  gate_ids: ["gate_one"],
  mode: "gates",
};

test("a viable or briefed row without a promotion is refused by the root conditional", () => {
  const legacy = fixture("idea/invalid-viable-without-promotion.json");
  assert.throws(
    () => assertValid("idea", legacy),
    (error: unknown) => {
      if (!(error instanceof SchemaValidationError)) return false;
      const required = error.errors.find((issue) => issue.keyword === "required");
      assert.ok(required, "the refusal must be the missing promotion");
      assert.equal(required.schemaPath, "#/allOf/0/then/required");
      assert.deepEqual(required.params, { missingProperty: "promotion" });
      return true;
    },
  );
});

test("a promotion outside viable or briefed is refused by the else branch", () => {
  const stray = { ...base(), status: "developed" as const, promotion: record };
  assert.throws(
    () => assertValid("idea", stray),
    (error: unknown) =>
      error instanceof SchemaValidationError &&
      error.errors.some((issue) =>
        issue.schemaPath.includes("/else/properties/promotion"),
      ),
  );
});

test("empty gate ids are not evidence: minItems refuses them", () => {
  const empty = base({ status: "viable", promotion: { ...record, gate_ids: [] } });
  assert.throws(
    () => assertValid("idea", empty),
    (error: unknown) =>
      error instanceof SchemaValidationError &&
      error.errors.some(
        (issue) => issue.keyword === "minItems" && issue.schemaPath.includes("gate_ids"),
      ),
  );
});

test("the valid promoted fixtures pass, including a human waiver", () => {
  for (const path of ["idea/valid-promoted.json", "idea/valid-waiver-promoted.json"]) {
    assert.doesNotThrow(() => assertValid("idea", fixture(path)), path);
  }
});

test("a waiver row is valid only with a human actor and a non-blank reason", () => {
  const baseRow = base({ status: "viable" });
  for (const [name, promotion, field, keyword] of [
    [
      "a model actor",
      {
        ...record,
        actor: { kind: "model", id: "router" },
        mode: "waiver" as const,
        reason: "ok",
      },
      "actor",
      "const",
    ],
    ["a blank reason", { ...record, mode: "waiver" as const, reason: "   " }, "reason", "pattern"],
  ] as const) {
    assert.throws(
      () => assertValid("idea", { ...baseRow, promotion }),
      (error: unknown) =>
        error instanceof SchemaValidationError &&
        error.errors.some(
          (issue) =>
            issue.schemaPath.includes(`/then/properties/${field}/`) &&
            issue.keyword === keyword,
        ),
      name,
    );
  }
  assert.doesNotThrow(() =>
    assertValid("idea", {
      ...baseRow,
      promotion: {
        ...record,
        actor: { kind: "model", id: "router" },
        mode: "gates",
      },
    }),
  );
});

test("legacy viable rows stay readable while a new bare viable is refused", () => {
  const dir = mkdtempSync(join(tmpdir(), "latent-158-c-"));
  const path = join(dir, "latent.sqlite");
  const store = new Store(path);
  try {
    // The store validates on write only, so an old row is readable as stored.
    const legacy = fixture("migration/158-legacy-viable.json") as Idea;
    const raw = new DatabaseSync(path);
    try {
      raw
        .prepare("INSERT INTO ideas (id, status, version, data, owner_id) VALUES (?, ?, ?, ?, ?)")
        .run(legacy.id, legacy.status, legacy.version, JSON.stringify(legacy), "local");
      raw
        .prepare("INSERT INTO idea_versions (idea_id, version, data) VALUES (?, ?, ?)")
        .run(legacy.id, legacy.version, JSON.stringify(legacy));
    } finally {
      raw.close();
    }

    assert.deepEqual(store.getIdea(legacy.id, "local"), legacy);
    assert.deepEqual(store.listIdeas("local", "viable"), [legacy]);

    assert.throws(
      () => store.putIdea({ ...legacy, id: "idea_legacy002" }, "local"),
      (error: unknown) =>
        error instanceof SchemaValidationError &&
        error.errors.some(
          (issue) =>
            issue.keyword === "required" &&
            issue.params?.missingProperty === "promotion",
        ),
    );
    assert.equal(store.getIdea("idea_legacy002", "local"), null);
  } finally {
    store.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("the schema checks a promotion's shape, not its evidence", () => {
  // A caller-supplied record with ids that never ran still passes. Pinned so a
  // later reader does not mistake schema validity for evidence.
  const forged = transition(base(), "viable", AT, { restore: record });
  assert.doesNotThrow(() => assertValid("idea", forged));
});
