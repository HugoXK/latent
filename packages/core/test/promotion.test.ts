import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { Store } from "../../store/src/index.js";
import { TemplateReconstructor } from "../../adapters/src/index.js";
import { igem } from "../../vertical-igem/src/index.js";
import {
  IdeaOutcomeError,
  PromotionError,
  SchemaValidationError,
  TransitionError,
  assertValid,
  createApplication,
  promote,
  transition,
} from "../src/index.js";
import type { Gate, Idea, Promotion } from "../src/index.js";

const AT = "2026-12-01T00:00:00.000Z";
const human = { kind: "human" as const, id: "operator-local" };

function idea(overrides: Partial<Idea> = {}): Idea {
  return {
    id: "idea_promote001", version: 2, title: "a biosensor", one_liner: "detects arsenic",
    status: "verifying", assumptions: [], claims: [], schema_version: "1.0.0",
    hypotheses: [{ id: "hyp_1", variant: "conservative", statement: "the reporter works", confidence: 0.4, confidence_basis: "C" }],
    ...overrides,
  };
}
function gate(overrides: Partial<Gate> = {}): Gate {
  return {
    id: "gate_promote001", name: "measurable readout", status: "pass", criteria: "dose response",
    falsifier: "no response above 2x background", fallback: "change_readout", hard: true,
    decided_by: "human", ...overrides,
  };
}
function ruleRefusal(fn: () => unknown, code: string, message?: RegExp): void {
  assert.throws(fn, (error: unknown) => {
    assert.ok(error instanceof PromotionError, `expected PromotionError, got ${String(error)}`);
    assert.equal(error.code, code);
    assert.ok(error instanceof TransitionError);
    if (message) assert.match(error.message, message);
    return true;
  });
}

// AC1: every rule refusal is a named PromotionError (not a TypeError or 500).
test("promote refuses blocking gates, empty evidence, bad waivers and unknown modes", () => {
  ruleRefusal(() => promote(idea(), [gate({ id: "gate_failed01", status: "fail" })], human, { now: AT }), "NOT_PROMOTABLE", /gate_failed01/);
  ruleRefusal(() => promote(idea(), [gate({ id: "gate_unknown1", status: "unknown" })], human, { now: AT }), "NOT_PROMOTABLE", /gate_unknown1/);
  ruleRefusal(() => promote(idea(), [], human, { now: AT }), "NOT_PROMOTABLE", /no gate evidence/);
  ruleRefusal(() => promote(idea(), [gate()], { kind: "model", id: "router" }, { mode: "waiver", reason: "agreed", now: AT }), "HUMAN_REQUIRED");
  for (const reason of [null, "", "   ", 123, {}, ["x"], true]) {
    ruleRefusal(() => promote(idea(), [gate()], human, { mode: "waiver", reason: reason as unknown as string, now: AT }), "REASON_REQUIRED");
  }
  ruleRefusal(() => promote(idea(), [gate()], human, { mode: "auto" as never, now: AT }), "INVALID_PROMOTION_MODE");
});

// AC2: the success path records gate ids, actor, mode, reason and at; version + 1.
test("promote records the gates, actor and mode and returns a valid idea", () => {
  const next = promote(idea(), [gate({ id: "gate_one" }), gate({ id: "gate_two" })], human, { now: AT });
  assert.equal(next.status, "viable");
  assert.equal(next.version, 3);
  assert.equal(next.updated_at, AT);
  assert.deepEqual(next.promotion, { actor: human, at: AT, gate_ids: ["gate_one", "gate_two"], mode: "gates", reason: null });
  assert.doesNotThrow(() => assertValid("idea", next));
  const waived = promote(idea(), [gate({ id: "gate_three" })], human, { mode: "waiver", reason: "the owner accepted the risk", now: AT });
  assert.deepEqual(waived.promotion, { actor: human, at: AT, gate_ids: ["gate_three"], mode: "waiver", reason: "the owner accepted the risk" });
});

// AC3: transition refuses a bare viable and validates a restore record without writes.
test("transition to viable needs a coherent restore record", () => {
  ruleRefusal(() => transition(idea(), "viable", AT), "PROMOTION_REQUIRED", /promote\(\)/);
  const store = new Store(":memory:");
  try {
    store.putIdea(idea(), "local");
    const before = store.getIdea("idea_promote001", "local");
    const forged: ReadonlyArray<[string, unknown]> = [
      ["empty gate ids", { actor: { kind: "human", id: "local" }, at: AT, gate_ids: [], mode: "gates" }],
      ["unknown actor kind", { actor: { kind: "robot" }, at: AT, gate_ids: ["gate_one"], mode: "gates" }],
      ["empty actor id", { actor: { kind: "human", id: "" }, at: AT, gate_ids: ["gate_one"], mode: "gates" }],
      ["future at", { actor: { kind: "human" }, at: "2999-01-01T00:00:00.000Z", gate_ids: ["gate_one"], mode: "gates" }],
      ["bad mode", { actor: { kind: "human" }, at: AT, gate_ids: ["gate_one"], mode: "auto" }],
      ["bare string", "promotion"],
    ];
    for (const [name, restore] of forged) {
      ruleRefusal(() => transition(idea(), "viable", AT, { restore: restore as Promotion }), "INVALID_PROMOTION_RESTORE");
      assert.deepEqual(store.getIdea("idea_promote001", "local"), before, name);
      assert.equal(store.listIdeaVersions("idea_promote001", "local").length, 1, name);
    }
    const record: Promotion = { actor: { kind: "human", id: "local" }, at: AT, gate_ids: ["gate_never_ran"], mode: "gates" };
    const restored = transition(idea(), "viable", AT, { restore: record });
    assert.equal(restored.status, "viable");
    assert.deepEqual(restored.promotion, record);
  } finally {
    store.close();
  }
});

// AC4: compileBrief walks developed -> verifying -> viable -> briefed via promote().
function appWithStore(store: Store) {
  return createApplication({ store, reconstructor: new TemplateReconstructor(), vertical: igem, clock: () => AT });
}
async function developedIdea(app: ReturnType<typeof appWithStore>) {
  const { idea: developed } = await app.develop(app.capture("a soil biosensor for arsenic").id);
  app.answerConstraint(developed.id, "lab.bsl", 1);
  app.answerConstraint(developed.id, "lab.readers", "plate_reader");
  app.answerConstraint(developed.id, "time.summer_weeks", 6);
  app.answerConstraint(developed.id, "success.metric", "detection_limit");
  app.decideAssumptions(developed.id, { all: true });
  app.decideGates(developed.id, "pass", { reason: "pilot data" });
  return developed;
}
test("compileBrief promotes through promote() and briefed keeps the record", async () => {
  const store = new Store(":memory:");
  try {
    const app = appWithStore(store);
    const developed = await developedIdea(app);
    const brief = await app.compileBrief(developed.id);
    assert.equal(brief.idea_id, developed.id);
    const briefed = store.getIdea(developed.id, "local");
    assert.equal(briefed?.status, "briefed");
    assert.ok(briefed?.promotion, "briefed row keeps the promotion record");
    assert.equal(briefed.promotion.mode, "gates");
    assert.ok(briefed.promotion.gate_ids.length >= 1);
    assert.equal(briefed.promotion.actor.kind, "human");
    assert.equal(briefed.promotion.at, AT);
  } finally {
    store.close();
  }
});
test("compileBrief refuses a legacy viable row with PROMOTION_REQUIRED", async () => {
  const dir = mkdtempSync(join(tmpdir(), "latent-158c-legacy-"));
  const path = join(dir, "latent.sqlite");
  const store = new Store(path);
  try {
    // A legacy row predates the schema rule: seed it without `putIdea`, which
    // now refuses the same shape. It stays readable, but compiling it must name
    // the promotion rule instead of surfacing as a schema error.
    const legacy = idea({ id: "idea_legacy001", status: "viable" });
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
    await assert.rejects(
      () => appWithStore(store).compileBrief("idea_legacy001"),
      (error: unknown) => error instanceof PromotionError && error.code === "PROMOTION_REQUIRED",
    );
  } finally {
    store.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

// AC5: reviveIdea restores the historical record; missing history is IDEA_INVALID_TRANSITION.
test("reviveIdea restores the historical promotion record", async () => {
  const store = new Store(":memory:");
  try {
    const app = appWithStore(store);
    const developed = await developedIdea(app);
    const promoted = app.promote(developed.id);
    assert.equal(promoted.status, "viable");
    const record = promoted.promotion;
    app.parkIdea(developed.id, { reason: "paused", principal: human });
    assert.equal(store.getIdea(developed.id, "local")?.promotion, undefined);
    const beforeRevive = store.getIdea(developed.id, "local")?.version ?? 0;
    const revived = app.reviveIdea(developed.id, { principal: human });
    assert.equal(revived.status, "viable");
    assert.deepEqual(revived.promotion, record);
    assert.equal(revived.version, beforeRevive + 1);
    const events = store.listEvents("local", developed.id);
    assert.equal(events.at(-1)?.type, "idea.revived");
    assert.equal((events.at(-1)?.data as { to?: string }).to, "viable");
  } finally {
    store.close();
  }
});
test("reviveIdea refuses viable when the history has no promotion record", () => {
  const store = new Store(":memory:");
  try {
    const parked = idea({ id: "idea_nohistory1", status: "parked", version: 3 });
    store.putIdea(parked, "local");
    store.appendEvent("idea.parked", parked.id, "local",
      { from: "viable", to: "parked", principal_id: "u", principal_kind: "human", at: AT, reason: "paused" }, AT);
    assert.throws(
      () => appWithStore(store).reviveIdea(parked.id, { principal: human }),
      (error: unknown) => error instanceof IdeaOutcomeError && error.code === "IDEA_INVALID_TRANSITION",
    );
    assert.equal(store.getIdea(parked.id, "local")?.status, "parked");
  } finally {
    store.close();
  }
});

// AC6: schema structure, inline objects (fixtures belong to #158-c).
test("a waiver record is valid only with a human actor and a non-blank reason", () => {
  const valid = idea({
    status: "viable",
    promotion: { actor: { kind: "human", id: "local" }, at: AT, gate_ids: ["gate_one"], mode: "waiver", reason: "owner accepted the risk" },
  });
  assert.doesNotThrow(() => assertValid("idea", valid));
  for (const promotion of [
    { ...valid.promotion, actor: { kind: "model", id: "router" } },
    { ...valid.promotion, reason: "" },
    { ...valid.promotion, reason: "   " },
    { ...valid.promotion, reason: null },
  ]) {
    assert.throws(() => assertValid("idea", { ...valid, promotion }), (error: unknown) => error instanceof SchemaValidationError);
  }
});
