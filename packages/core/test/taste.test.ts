import test from "node:test";
import assert from "node:assert/strict";

import {
  TASTE_FEATURES,
  TasteError,
  TasteModel,
  extractFeatures,
  learnWeights,
  type StoredTasteEvent,
  type TasteStore,
} from "../src/taste.js";
import type { Idea } from "../src/types.js";

/** A store that keeps only what the model reads, so each case is exact. */
class MemoryTasteStore implements TasteStore {
  readonly events: StoredTasteEvent[] = [];
  readonly ideas = new Map<string, Idea>();
  #next = 0;

  appendEvent(type: string, subject: string, _ownerId: string, data?: unknown): string {
    this.#next += 1;
    const id = `evt_${String(this.#next).padStart(4, "0")}`;
    this.events.push({
      id,
      at: `2026-12-08T00:00:${String(this.#next).padStart(2, "0")}.000Z`,
      type,
      subject,
      data,
    });
    return id;
  }

  listEvents(_ownerId: string): readonly StoredTasteEvent[] {
    return this.events;
  }

  getIdea(id: string, _ownerId: string): Idea | null {
    return this.ideas.get(id) ?? null;
  }

  /** Seed one idea with the given hypotheses, the shape `#194` records. */
  seedIdea(id: string, variants: Record<string, string>): void {
    this.ideas.set(id, {
      id,
      fragment_id: "frag_1",
      status: "developing",
      version: 1,
      vertical: "igem",
      claims: [],
      hypotheses: Object.entries(variants).map(([variant, statement]) => ({
        id: `hyp_${variant}`,
        variant: variant as Idea["hypotheses"][number]["variant"],
        statement,
        confidence: 0.5,
        confidence_basis: "assumption",
      })),
      assumptions: [],
      open_questions: [],
      gate_ids: [],
      created_at: "2026-12-08T00:00:00.000Z",
      updated_at: "2026-12-08T00:00:00.000Z",
      owner_id: "local",
    } as unknown as Idea);
  }

  record(signal: "kept" | "edited" | "deleted", ideaId: string, variant: string): void {
    this.appendEvent(`reconstruction.${signal}`, ideaId, "local", {
      idea_id: ideaId,
      variant,
    });
  }
}

function model(store: TasteStore, env: Record<string, string | undefined> = {}): TasteModel {
  return new TasteModel({
    store,
    ownerId: "local",
    env,
    now: () => new Date("2026-12-08T00:00:00.000Z"),
  });
}

const WELL_EVIDENCED =
  "Measured 12 samples: the result held because the source dataset was cited.";
const HEDGED = "We may perhaps think the plan might possibly work, it seems likely.";

test("#200 explain() keeps the declared feature order and repeats byte for byte", () => {
  const store = new MemoryTasteStore();
  store.seedIdea("idea_1", { bold: WELL_EVIDENCED, cautious: HEDGED });
  store.record("kept", "idea_1", "bold");
  const taste = model(store);

  assert.deepEqual(
    TASTE_FEATURES,
    ["evidence", "specificity", "hedging", "brevity"],
    "the platform order is the contract, not a Map's insertion order",
  );
  const first = taste.explain(WELL_EVIDENCED);
  const second = taste.explain(WELL_EVIDENCED);
  assert.deepEqual(first.features.map((row) => row.name), [...TASTE_FEATURES]);
  assert.equal(JSON.stringify(first), JSON.stringify(second));
  assert.equal(first.disabled, false);
});

test("#200 cold start declares its policy and learns nothing yet", () => {
  const store = new MemoryTasteStore();
  const taste = model(store);
  const explained = taste.explain(WELL_EVIDENCED);

  assert.equal(explained.reason, "cold-start default");
  assert.equal(explained.score, 0.5);
  assert.ok(
    explained.features.every((row) => row.weight === 0 && row.contribution === 0),
    "no feature may carry a learned weight before any feedback row exists",
  );
  assert.deepEqual(taste.show(), {
    enabled: true,
    features: TASTE_FEATURES.map((name) => ({ name, weight: 0 })),
    samples: 0,
  });
});

test("#200 the same twenty signals learn the same weights twice", () => {
  const statements = [WELL_EVIDENCED, HEDGED, "12 samples, 3 arms, measured twice."];
  const signals = Array.from({ length: 20 }, (_, index) => ({
    signal: (["keep", "edit", "delete"] as const)[index % 3]!,
    text: statements[index % statements.length]!,
  }));
  assert.deepEqual(learnWeights(signals), learnWeights(signals));
  assert.deepEqual(learnWeights(signals), learnWeights([...signals].reverse().reverse()));
});

test("#200 the event names the model folds are #194's own names", () => {
  // The model must not invent a parallel event vocabulary: if `#194` renames a
  // decision event, the fold silently stops learning and only this fails.
  const store = new MemoryTasteStore();
  store.seedIdea("idea_1", { bold: WELL_EVIDENCED });
  store.record("kept", "idea_1", "bold");
  store.record("edited", "idea_1", "bold");
  store.record("deleted", "idea_1", "bold");
  const taste = model(store);
  assert.equal(taste.show().samples, 3);
});

test("#200 disabling writes nothing and explain() says it is off", () => {
  const store = new MemoryTasteStore();
  store.seedIdea("idea_1", { bold: WELL_EVIDENCED });
  const taste = model(store);
  taste.disable();

  const before = store.events.length;
  const recorded = taste.record({ idea_id: "idea_1", variant: "bold", signal: "keep" });
  assert.equal(recorded.learned, false);
  assert.equal(store.events.length, before, "a disabled model writes no feedback row");

  const explained = taste.explain(WELL_EVIDENCED);
  assert.equal(explained.disabled, true);
  assert.equal(explained.score, null);
  assert.deepEqual(explained.features, []);

  // The env switch is the same off, even if the stored marker says enabled.
  const envOff = model(store, { LATENT_TASTE: "off" });
  envOff.enable();
  assert.equal(envOff.enabled(), false);
  assert.equal(envOff.explain(WELL_EVIDENCED).disabled, true);

  taste.enable();
  assert.equal(taste.enabled(), true);
  assert.equal(
    taste.show().samples,
    0,
    "a decision made while the model was off is never learned retroactively",
  );
});

test("#200 clear returns show() to the cold-start bytes", () => {
  const store = new MemoryTasteStore();
  store.seedIdea("idea_1", { bold: WELL_EVIDENCED, cautious: HEDGED });
  const taste = model(store);
  const cold = JSON.stringify(taste.show());

  store.record("kept", "idea_1", "bold");
  store.record("deleted", "idea_1", "cautious");
  assert.notEqual(taste.show().samples, 0);
  assert.notEqual(JSON.stringify(taste.show()), cold);

  taste.clear();
  assert.equal(JSON.stringify(taste.show()), cold);
});

test("#200 a signal whose variant is gone is an error, not a silent zero", () => {
  const store = new MemoryTasteStore();
  store.seedIdea("idea_1", { bold: WELL_EVIDENCED });
  const taste = model(store);
  assert.throws(
    () => taste.record({ idea_id: "idea_1", variant: "nope", signal: "keep" }),
    (error: unknown) => error instanceof TasteError && error.code === "TASTE_UNKNOWN_SIGNAL",
  );
});

test("#200 evidence raises the score and hedging lowers it, visibly", () => {
  const store = new MemoryTasteStore();
  store.seedIdea("idea_1", { bold: WELL_EVIDENCED, cautious: HEDGED });
  store.record("kept", "idea_1", "bold");
  store.record("deleted", "idea_1", "cautious");
  const taste = model(store);

  const bold = taste.explain(WELL_EVIDENCED);
  const cautious = taste.explain(HEDGED);
  assert.ok(bold.score !== null && cautious.score !== null);
  assert.ok(bold.score > 0.5, `evidence should lift the score, got ${bold.score}`);
  assert.ok(cautious.score < 0.5, `hedging should lower the score, got ${cautious.score}`);
  assert.equal(
    bold.reason,
    "learned from 2 signals",
    "the reason names the sample size instead of implying a model",
  );
});

test("#200 features are normalised so length alone is not evidence", () => {
  const short = extractFeatures("Measured 3 samples.");
  const long = extractFeatures(`Measured 3 samples. ${"padding ".repeat(40)}`);
  assert.ok(long.evidence < short.evidence);
  assert.equal(short.brevity > long.brevity, true);
  assert.deepEqual(extractFeatures(""), { evidence: 0, specificity: 0, hedging: 0, brevity: 0 });
});
