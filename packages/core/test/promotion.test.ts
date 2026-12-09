import test from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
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
import type { Gate, Idea, Promotion, PromotionActor } from "../src/index.js";
import { Store } from "../../store/src/index.js";
import { TemplateReconstructor } from "../../adapters/src/index.js";
import { igem } from "../../vertical-igem/src/index.js";

/**
 * `#158-a` (W1-01a): the promotion rule itself. The schema's root conditional
 * and the HTTP/CLI surfaces are the sibling slices; at this tip a `putIdea`
 * with a bare `viable` is still writable, and no test here claims otherwise.
 */

const AT = "2026-12-01T00:00:00.000Z";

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

const human: PromotionActor = { kind: "human", id: "operator-local" };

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
    (error: unknown) => error instanceof PromotionError && error.code === "NOT_PROMOTABLE",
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
    (error: unknown) => error instanceof PromotionError && error.code === "HUMAN_REQUIRED",
  );
});

test("a waiver needs a reason, and a blank one is no reason", () => {
  for (const reason of [null, "", "   "]) {
    assert.throws(
      () => promote(idea(), [gate()], human, { mode: "waiver", reason, now: AT }),
      (error: unknown) => error instanceof PromotionError && error.code === "REASON_REQUIRED",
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
      (error: unknown) => error instanceof PromotionError && error.code === "REASON_REQUIRED",
      `reason ${JSON.stringify(reason)} must be refused`,
    );
  }
});

test("an unknown promotion mode is refused by name", () => {
  assert.throws(
    () => promote(idea(), [gate()], human, { mode: "auto" as never, now: AT }),
    (error: unknown) => error instanceof PromotionError && error.code === "INVALID_PROMOTION_MODE",
  );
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

test("a restored promotion record is checked before transition trusts it", () => {
  // `transition(..., { restore })` used to write whatever object it was handed,
  // so `gate_ids: []` reached `viable` through the revive hatch. Coherence is
  // checked at the point of acceptance; provenance is not knowable here.
  const incoherent: ReadonlyArray<readonly [string, unknown]> = [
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
  for (const [name, forged] of incoherent) {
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

test("the waiver record is structurally constrained by the schema (AC6)", () => {
  const base = idea({ status: "viable" });
  const waiver = (actor: PromotionActor, reason: string): Idea => ({
    ...base,
    promotion: { actor, at: AT, gate_ids: ["gate_one"], mode: "waiver", reason },
  });
  assert.doesNotThrow(() => assertValid("idea", waiver(human, "owner waived the readout")));
  for (const [name, row] of [
    ["a model actor", waiver({ kind: "model", id: "router" }, "the model says so")],
    ["a blank reason", waiver(human, "   ")],
    ["no gate ids", { ...base, promotion: { actor: human, at: AT, gate_ids: [], mode: "gates" } }],
  ] as const) {
    assert.throws(
      () => assertValid("idea", row as Idea),
      (error: unknown) => error instanceof SchemaValidationError,
      name,
    );
  }
});

test("the application promotes once and appends one idea.promoted event", async () => {
  const store = new Store(":memory:");
  try {
    const app = createApplication({ store, reconstructor: new TemplateReconstructor(), vertical: igem });
    const fragment = app.capture("a soil biosensor for arsenic");
    const { idea: developed } = await app.develop(fragment.id);
    app.answerConstraint(developed.id, "lab.bsl", 1);
    app.decideAssumptions(developed.id, { all: true });
    app.decideGates(developed.id, "pass", { reason: "pilot data" });

    const promoted = app.promote(developed.id, { actor: human });
    assert.equal(promoted.status, "viable");
    assert.equal(promoted.promotion?.mode, "gates");

    const events = store
      .listEvents("local", developed.id)
      .filter((event) => event.type === "idea.promoted");
    assert.equal(events.length, 1);
    const payload = events[0]?.data as { gate_ids?: string[]; mode?: string; actor_kind?: string };
    assert.equal(payload.mode, "gates");
    assert.equal(payload.actor_kind, "human");
    assert.deepEqual(payload.gate_ids, promoted.promotion?.gate_ids);
    assert.deepEqual(store.getIdea(developed.id, "local"), promoted);
  } finally {
    store.close();
  }
});

test("compiling a legacy viable row refuses with PROMOTION_REQUIRED, not a schema error", async () => {
  const dir = mkdtempSync(join(tmpdir(), "latent-158-legacy-"));
  const path = join(dir, "latent.sqlite");
  const store = new Store(path);
  try {
    // A row promoted before #158 is readable but carries no record. `putIdea`
    // now refuses the shape, so the old row is seeded as the store would have
    // written it. Compiling it would rewrite it without the record, and it
    // cannot be re-promoted (`viable` has no edge back), so the refusal is named.
    const legacy = idea({ status: "viable", id: "idea_legacy001" });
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
    const app = createApplication({ store, reconstructor: new TemplateReconstructor(), vertical: igem });
    await assert.rejects(
      () => app.compileBrief("idea_legacy001"),
      (error: unknown) => error instanceof PromotionError && error.code === "PROMOTION_REQUIRED",
    );
  } finally {
    store.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("the deployment principal cannot record a human waiver", async () => {
  const store = new Store(":memory:");
  try {
    const app = createApplication({
      store,
      reconstructor: new TemplateReconstructor(),
      vertical: igem,
      principal: { id: "model-router", kind: "agent", ownerId: "local" },
    });
    // Two separate developed ideas: promotion is one-way, so the waiver refusal
    // cannot be asked of the idea that is already `viable`.
    const prepare = async (text: string): Promise<string> => {
      const fragment = app.capture(text);
      const { idea: developed } = await app.develop(fragment.id);
      app.answerConstraint(developed.id, "lab.bsl", 1);
      app.decideAssumptions(developed.id, { all: true });
      store.putGates(
        developed.id,
        store
          .listGates(developed.id, "local")
          .map((item) => ({ ...item, status: "pass" as const, decided_by: "human" as const })),
        "local",
      );
      return developed.id;
    };

    const promoted = app.promote(await prepare("a soil biosensor for arsenic"));
    assert.equal(promoted.promotion?.mode, "gates");
    assert.deepEqual(promoted.promotion?.actor, { kind: "model", id: "model-router" });

    const second = await prepare("a second soil biosensor");
    assert.throws(
      () => app.promote(second, { mode: "waiver", reason: "the model says so" }),
      (error: unknown) => error instanceof PromotionError && error.code === "HUMAN_REQUIRED",
    );
  } finally {
    store.close();
  }
});
