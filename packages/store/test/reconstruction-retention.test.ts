import test from "node:test";
import assert from "node:assert/strict";
import {
  Store,
  EVIDENCE_EVENT_TYPES,
  PURGEABLE_EVENT_TYPES,
} from "../src/index.js";

/**
 * #473: the five `reconstruction.*` types were retained because nobody listed
 * them, not because a decision said so. `auditRetention()` reported them under
 * `retained_types`, which is the "on neither list" bucket. These tests pin the
 * category: evidence, default-retained, deleted only with `includeEvidence`.
 */

const RECONSTRUCTION_TYPES = [
  "reconstruction.shown",
  "reconstruction.accepted",
  "reconstruction.edited",
  "reconstruction.kept",
  "reconstruction.deleted",
] as const;

// Older than any window this test asks for, fixed so the rows cannot age into a
// different category between runs.
const AT = "2025-01-01T00:00:00.000Z";

function seeded(): { store: Store; ids: string[] } {
  const store = new Store(":memory:");
  const ids = RECONSTRUCTION_TYPES.map((type, index) => {
    const id = store.appendEvent(type, `idea_recon_${index}`, "local", {}, AT);
    store.enqueueOutbox(id, type, `idea_recon_${index}`, {}, AT);
    return id;
  });
  return { store, ids };
}

test("the five reconstruction types are evidence, not purgeable by default", () => {
  for (const type of RECONSTRUCTION_TYPES) {
    assert.ok(
      (EVIDENCE_EVENT_TYPES as readonly string[]).includes(type),
      `${type} must be named in EVIDENCE_EVENT_TYPES`,
    );
    assert.ok(
      !(PURGEABLE_EVENT_TYPES as readonly string[]).includes(type),
      `${type} must not be purgeable by default`,
    );
  }
  for (const type of PURGEABLE_EVENT_TYPES) {
    assert.ok(
      ["fragment.captured", "idea.developed", "assumption.decided", "constraint.answered", "brief.compiled"].includes(type),
      `${type} left the default purge set`,
    );
  }
});

test("auditRetention names the five as evidence and keeps them out of retained_types", () => {
  const { store } = seeded();
  try {
    const unknown = store.appendEvent("budget.exceeded", "budget_1", "local", {}, AT);
    const gate = store.appendEvent("gate.decided", "gate_1", "local", {}, AT);
    const report = store.auditRetention();
    for (const type of RECONSTRUCTION_TYPES) {
      assert.ok(report.evidence_types.includes(type), `${type} missing from evidence_types`);
      assert.ok(!report.retained_types.includes(type), `${type} is still retained by omission`);
    }
    assert.ok(!report.retained_types.includes("gate.decided"));
    assert.deepEqual(report.retained_types, ["budget.exceeded"]);
    assert.ok(store.listEvents("local").some((event) => event.id === unknown));
    assert.ok(store.listEvents("local").some((event) => event.id === gate));
  } finally {
    store.close();
  }
});

test("listPurgeable selects the five only with includeEvidence", () => {
  const { store, ids } = seeded();
  try {
    const before = "2026-01-01T00:00:00.000Z";
    const plain = store.listPurgeable("local", { before });
    assert.deepEqual(
      plain.filter((row) => row.type.startsWith("reconstruction.")),
      [],
      "a default purge must not select a reconstruction event",
    );
    const withEvidence = store.listPurgeable("local", { before, includeEvidence: true });
    assert.deepEqual(
      withEvidence.map((row) => row.id).sort(),
      [...ids].sort(),
    );
  } finally {
    store.close();
  }
});

test("purgeAuditEvents keeps the five unless includeEvidence is passed, then removes rows and outbox copies", () => {
  const { store, ids } = seeded();
  try {
    const dry = store.purgeAuditEvents("local", { windowDays: 90, dryRun: true });
    assert.equal(dry.would_delete, 0, "a default dry run selects no reconstruction row");
    assert.equal(dry.deleted, 0);

    const kept = store.purgeAuditEvents("local", { windowDays: 90 });
    assert.equal(kept.deleted, 0);
    assert.equal(store.listEvents("local").filter((event) => ids.includes(event.id)).length, 5);

    const removed = store.purgeAuditEvents("local", { windowDays: 90, includeEvidence: true });
    assert.equal(removed.deleted, 5);
    assert.deepEqual(removed.by_type, {
      "reconstruction.accepted": 1,
      "reconstruction.deleted": 1,
      "reconstruction.edited": 1,
      "reconstruction.kept": 1,
      "reconstruction.shown": 1,
    });
    assert.equal(store.listEvents("local").filter((event) => ids.includes(event.id)).length, 0);
    assert.deepEqual(
      store.drainOutbox().filter((row) => ids.includes(row.event_id)),
      [],
      "the outbox copy must go with the event",
    );
  } finally {
    store.close();
  }
});
