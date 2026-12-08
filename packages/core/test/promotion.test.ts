import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  PromotionError,
  SchemaValidationError,
  TransitionError,
  assertValid,
  createApplication,
  decideGate,
  promote,
  transition,
} from "../src/index.js";
import type { Gate, Idea, Promotion } from "../src/index.js";
import { Store } from "../../store/src/index.js";
import { TemplateReconstructor } from "../../adapters/src/index.js";
import { igem } from "../../vertical-igem/src/index.js";

const AT = "2026-12-01T00:00:00.000Z";

function fixture(path: string): unknown {
  return JSON.parse(
    readFileSync(
      fileURLToPath(new URL(`../../../data/fixtures/${path}`, import.meta.url)),
      "utf8",
    ),
  ) as unknown;
}

function idea(overrides: Partial<Idea> = {}): Idea {
  return {
    id: "idea_promote001",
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

function gate(overrides: Partial<Gate> = {}): Gate {
  return {
    id: "gate_promote001",
    name: "measurable readout",
    status: "pass",
    criteria: "dose response",
    falsifier: "no response above 2x background",
    fallback: "change_readout",
    hard: true,
    decided_by: "human",
    ...overrides,
  };
}

const human = { kind: "human" as const, id: "operator-local" };

test("promote refuses a hard gate that failed, and names it", () => {
  assert.throws(
    () => promote(idea(), [gate({ id: "gate_failed01", status: "fail" })], human, { now: AT }),
    (error: unknown) =>
      error instanceof PromotionError &&
      error.code === "NOT_PROMOTABLE" &&
      error.message.includes("gate_failed01"),
  );
});

test("promote refuses a hard gate nobody decided", () => {
  assert.throws(
    () => promote(idea(), [gate({ id: "gate_unknown1", status: "unknown" })], human, { now: AT }),
    (error: unknown) =>
      error instanceof PromotionError && error.code === "NOT_PROMOTABLE",
  );
});

test("promote refuses an empty gate set: no evidence is not evidence", () => {
  assert.throws(
    () => promote(idea(), [], human, { now: AT }),
    (error: unknown) =>
      error instanceof PromotionError &&
      error.code === "NOT_PROMOTABLE" &&
      /at least one gate/.test(error.message),
  );
});

test("a waiver needs a human actor", () => {
  assert.throws(
    () =>
      promote(idea(), [gate()], { kind: "model", id: "router" }, {
        mode: "waiver",
        reason: "the reviewer agreed",
        now: AT,
      }),
    (error: unknown) =>
      error instanceof PromotionError && error.code === "HUMAN_REQUIRED",
  );
});

test("a waiver needs a reason, and a blank one is no reason", () => {
  for (const reason of [null, "", "   "]) {
    assert.throws(
      () =>
        promote(idea(), [gate()], human, {
          mode: "waiver",
          reason,
          now: AT,
        }),
      (error: unknown) =>
        error instanceof PromotionError && error.code === "REASON_REQUIRED",
      `reason ${JSON.stringify(reason)} must be refused`,
    );
  }
});

test("a non-string waiver reason is a rule refusal, not a TypeError", () => {
  for (const reason of [123, {}, ["x"], true]) {
    assert.throws(
      () =>
        promote(idea(), [gate()], human, {
          mode: "waiver",
          reason: reason as unknown as string,
          now: AT,
        }),
      (error: unknown) =>
        error instanceof PromotionError && error.code === "REASON_REQUIRED",
      `reason ${JSON.stringify(reason)} must be refused`,
    );
  }
});

test("promote records the gates, the actor and the mode; version moves by one", () => {
  const passed = [
    gate({ id: "gate_one" }),
    decideGate(gate({ id: "gate_two" }), "pass", { principal: { id: "local", kind: "human" } }, "pilot data"),
  ];
  const next = promote(idea(), passed, human, { now: AT });
  assert.equal(next.status, "viable");
  assert.equal(next.version, 3);
  assert.equal(next.updated_at, AT);
  assert.deepEqual(next.promotion, {
    actor: human,
    at: AT,
    gate_ids: ["gate_one", "gate_two"],
    mode: "gates",
    reason: null,
  });
  // The result is a row the schema accepts, which is the other half of the rule.
  assert.doesNotThrow(() => assertValid("idea", next));
});

test("transition can no longer produce a viable idea", () => {
  assert.throws(
    () => transition(idea(), "viable", AT),
    (error: unknown) =>
      error instanceof TransitionError &&
      error.code === "PROMOTION_REQUIRED" &&
      /promote\(\)/.test(error.message),
  );
});

test("the store checks a promotion's shape, not its evidence", () => {
  const dir = mkdtempSync(join(tmpdir(), "latent-158-trust-"));
  const path = join(dir, "latent.sqlite");
  const store = new Store(path);
  try {
    // The trust boundary ADR 0084 states: `transition` accepts a caller-supplied
    // `restore` record, checks only that it is coherent (`#545`), and `putIdea`
    // validates only the shape. A `gates` record whose ids never ran therefore
    // reaches the store, so the schema must not be read as evidence. Pinned here
    // so a later reader sees the limit, and so any change that closes it has to
    // update this test on purpose.
    const forged: Promotion = {
      actor: { kind: "human", id: "local" },
      at: AT,
      gate_ids: ["gate_never_ran"],
      mode: "gates",
    };
    const promoted = transition(idea(), "viable", AT, { restore: forged });
    assert.equal(promoted.status, "viable");
    assert.deepEqual(promoted.promotion, forged);
    store.putIdea(promoted, "local");
    assert.equal(store.getIdea(promoted.id, "local")?.status, "viable");
  } finally {
    store.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a restored promotion record is checked before `transition` trusts it", () => {
  // `#545` finding 1: `transition(idea, "viable", at, { restore })` used to write
  // whatever object it was handed, so a record asserting that no gate ran
  // (`gate_ids: []`) reached `viable` through the revive hatch. The record is
  // still a caller's claim — only the shape and its coherence are checked, never
  // whether the gates ran — but a record that cannot be a promotion at all is
  // refused with a rule error instead of being written onto the row.
  const coherence: ReadonlyArray<readonly [string, unknown]> = [
    ["no gate ids", { actor: { kind: "human", id: "local" }, at: AT, gate_ids: [], mode: "gates" }],
    ["a blank gate id", { actor: { kind: "human" }, at: AT, gate_ids: ["  "], mode: "gates" }],
    ["no actor", { at: AT, gate_ids: ["gate_one"], mode: "gates" }],
    ["an unknown actor kind", { actor: { kind: "robot" }, at: AT, gate_ids: ["gate_one"], mode: "gates" }],
    ["an empty actor id", { actor: { kind: "human", id: "" }, at: AT, gate_ids: ["gate_one"], mode: "gates" }],
    ["an at that is not a date-time", { actor: { kind: "human" }, at: "yesterday", gate_ids: ["gate_one"], mode: "gates" }],
    ["an at in the future", { actor: { kind: "human" }, at: "2999-01-01T00:00:00.000Z", gate_ids: ["gate_one"], mode: "gates" }],
    ["an unknown mode", { actor: { kind: "human" }, at: AT, gate_ids: ["gate_one"], mode: "auto" }],
    ["a bare string", "promotion"],
  ];
  for (const [name, forged] of coherence) {
    assert.throws(
      () => transition(idea(), "viable", AT, { restore: forged as Promotion }),
      (error: unknown) =>
        error instanceof PromotionError && error.code === "INVALID_PROMOTION_RESTORE",
      name,
    );
  }

  // The coherent shape still restores: this is the revive hatch, not a second
  // promotion path, so it has to keep working for the record the history holds.
  const record: Promotion = {
    actor: { kind: "human", id: "local" },
    at: AT,
    gate_ids: ["gate_never_ran"],
    mode: "gates",
  };
  const revived = transition(idea(), "viable", AT, { restore: record });
  assert.equal(revived.status, "viable");
  assert.deepEqual(revived.promotion, record);
});

test("a viable row without promotion is refused at the schema boundary", () => {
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

test("a promoted row is a valid fixture, and a promotion outside viable is refused", () => {
  const promoted = fixture("idea/valid-promoted.json");
  assert.doesNotThrow(() => assertValid("idea", promoted));

  const stray = { ...(promoted as Idea), status: "developed" as const };
  assert.throws(
    () => assertValid("idea", stray),
    (error: unknown) =>
      error instanceof SchemaValidationError &&
      error.errors.some((issue) => issue.schemaPath.includes("/else/properties/promotion")),
  );
});

test("a waiver row is valid only with a human actor and a non-blank reason", () => {
  assert.doesNotThrow(() => assertValid("idea", fixture("idea/valid-waiver-promoted.json")));

  // Waiver semantics used to be unchecked: a row could say mode "waiver" while
  // the actor was a model or the reason was null, and an embedder writing
  // `putIdea` directly could produce exactly that. The schema now states the
  // rule the use case already enforced.
  for (const [positive, member, keyword] of [
    ["idea/invalid-waiver-model.json", "actor", "const"],
    ["idea/invalid-waiver-no-reason.json", "reason", "type"],
  ] as const) {
    assert.throws(
      () => assertValid("idea", fixture(positive)),
      (error: unknown) =>
        error instanceof SchemaValidationError &&
        error.errors.some(
          (issue) =>
            issue.schemaPath.includes(`/then/properties/${member}/`) &&
            issue.keyword === keyword,
        ),
      positive,
    );
  }
});

test("legacy viable rows stay readable while a new bare viable is refused", () => {
  const dir = mkdtempSync(join(tmpdir(), "latent-158-"));
  const path = join(dir, "latent.sqlite");
  const store = new Store(path);
  try {
    // A row written before the rule existed: no `promotion`, status viable. The
    // store validates on write only, so this is how old data is read today.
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
    assert.deepEqual(store.listIdeas("local", "viable"), [legacy]);

    // The same shape as a *new* write is refused where the rule is enforced.
    assert.throws(
      () => store.putIdea({ ...legacy, id: "idea_legacy002" }, "local"),
      (error: unknown) =>
        error instanceof SchemaValidationError &&
        error.errors.some((issue) => issue.keyword === "required" && issue.params?.missingProperty === "promotion"),
    );
  } finally {
    store.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("compiling a legacy viable row refuses with PROMOTION_REQUIRED, not a schema error", async () => {
  const dir = mkdtempSync(join(tmpdir(), "latent-158-legacy-"));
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

    const app = createApplication({
      store,
      reconstructor: new TemplateReconstructor(),
      vertical: igem,
    });
    // The row is readable but cannot be compiled: `viable -> briefed` would
    // write it back without the promotion the schema requires, and `promote()`
    // cannot re-promote it (viable -> viable is not a transition). The refusal
    // names the rule instead of surfacing as SCHEMA_INVALID.
    await assert.rejects(
      () => app.compileBrief(legacy.id),
      (error: unknown) =>
        error instanceof PromotionError && error.code === "PROMOTION_REQUIRED",
    );
  } finally {
    store.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("the application promotes once and appends one idea.promoted event", async () => {
  const store = new Store(":memory:");
  try {
    const app = createApplication({
      store,
      reconstructor: new TemplateReconstructor(),
      vertical: igem,
    });
    const fragment = app.capture("a soil biosensor for arsenic");
    const { idea: developed } = await app.develop(fragment.id);
    app.answerConstraint(developed.id, "lab.bsl", 1);
    app.decideAssumptions(developed.id, { all: true });
    app.decideGates(developed.id, "pass", { reason: "pilot data" });

    const promoted = app.promote(developed.id, { actor: human });
    assert.equal(promoted.status, "viable");
    assert.equal(promoted.promotion?.mode, "gates");

    const events = store.listEvents("local", developed.id).filter((event) => event.type === "idea.promoted");
    assert.equal(events.length, 1);
    const payload = events[0]?.data as {
      gate_ids?: string[];
      mode?: string;
      actor_kind?: string;
    };
    assert.equal(payload.mode, "gates");
    assert.equal(payload.actor_kind, "human");
    assert.deepEqual(payload.gate_ids, promoted.promotion?.gate_ids);
    assert.deepEqual(store.getIdea(developed.id, "local"), promoted);
  } finally {
    store.close();
  }
});

test("the application records the deployment principal, so a model cannot waive", async () => {
  const store = new Store(":memory:");
  try {
    const app = createApplication({
      store,
      reconstructor: new TemplateReconstructor(),
      vertical: igem,
      principal: { id: "model-router", kind: "agent", ownerId: "local" },
    });
    const fragment = app.capture("a soil biosensor for arsenic");
    const { idea: developed } = await app.develop(fragment.id);
    app.answerConstraint(developed.id, "lab.bsl", 1);
    app.decideAssumptions(developed.id, { all: true });
    // A person decided these gates (written straight to the store for this
    // test); the model may promote on that evidence, and the row says so.
    store.putGates(
      developed.id,
      store
        .listGates(developed.id, "local")
        .map((gate) => ({ ...gate, status: "pass" as const, decided_by: "human" as const })),
      "local",
    );
    const promoted = app.promote(developed.id);
    assert.equal(promoted.promotion?.mode, "gates");
    assert.deepEqual(promoted.promotion?.actor, { kind: "model", id: "model-router" });

    // The same deployment cannot record a human waiver.
    const other = (await app.develop(app.capture("a second biosensor").id)).idea;
    app.answerConstraint(other.id, "lab.bsl", 1);
    app.decideAssumptions(other.id, { all: true });
    assert.throws(
      () => app.promote(other.id, { mode: "waiver", reason: "the model says so" }),
      (error: unknown) =>
        error instanceof PromotionError && error.code === "HUMAN_REQUIRED",
    );
  } finally {
    store.close();
  }
});
