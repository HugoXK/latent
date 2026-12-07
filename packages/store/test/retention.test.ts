import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  AUDIT_RETENTION_DAYS_DEFAULT,
  AUDIT_RETENTION_DAYS_MAX,
  AuditRetentionError,
  EVIDENCE_EVENT_TYPES,
  PURGEABLE_EVENT_TYPES,
  Store,
  auditCutoff,
  auditRetentionDays,
} from "../src/index.js";

const DAY = 24 * 60 * 60 * 1000;
const NOW = Date.parse("2026-12-02T00:00:00.000Z");

function daysAgo(days: number): string {
  return new Date(NOW - days * DAY).toISOString();
}

// AC 3: purge is off by default. Nothing on the open path may delete a row.
//
// The row has to exist *before* the store opens, and the store has to be a second
// open of the same file: `:memory:` starts empty, so writing the ancient row after
// the constructor proves nothing about the open path. A `DELETE` in the
// constructor is the mutation this test exists to catch.
test("opening a store deletes nothing, however old the rows are", () => {
  const dir = mkdtempSync(join(tmpdir(), "latent-retention-"));
  const path = join(dir, "retention.sqlite");
  let ancient = "";
  try {
    const first = new Store(path);
    try {
      ancient = first.appendEvent("fragment.captured", "frg_ancient", "local", {}, daysAgo(4000));
    } finally {
      first.close();
    }

    const reopened = new Store(path);
    try {
      const ids = reopened.listEvents("local").map((event) => event.id);
      assert.ok(ids.includes(ancient), "a row older than the window was deleted on open");
      assert.equal(reopened.auditRetention().purge, "off");
    } finally {
      reopened.close();
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

// B2: `retained_types` describes this store, not just the evidence constants.
// #473: it is the "on neither list" bucket, not every type a purge skips; the
// evidence category is reported in `evidence_types`.
test("retained_types lists types on neither list, not evidence", () => {
  const store = new Store(":memory:");
  try {
    const evidence = store.appendEvent("gate.decided", "gate_1", "local", {}, daysAgo(400));
    const unknown = store.appendEvent("budget.exceeded", "budget_1", "local", {}, daysAgo(400));
    const purgeable = store.appendEvent("fragment.captured", "frg_1", "local", {}, daysAgo(400));
    const report = store.auditRetention();
    assert.deepEqual(report.evidence_types, [...EVIDENCE_EVENT_TYPES]);
    assert.deepEqual(report.retained_types, ["budget.exceeded"]);
    assert.ok(report.evidence_types.includes("gate.decided"));
    assert.ok(!report.retained_types.includes("gate.decided"));
    assert.ok(!report.retained_types.includes("fragment.captured"));
    // Nothing was deleted while reporting.
    assert.deepEqual(
      store.listEvents("local").map((event) => event.id).sort(),
      [evidence, unknown, purgeable].sort(),
    );
  } finally {
    store.close();
  }
});

// B3: the query a purge will call, with its two exclusion rules.
test("listPurgeable selects only allowlisted types unless evidence is asked for", () => {
  const store = new Store(":memory:");
  try {
    const cutoff = auditCutoff(90, NOW);
    const oldFragment = store.appendEvent("fragment.captured", "frg_old", "local", {}, daysAgo(400));
    const oldIdea = store.appendEvent("idea.developed", "idea_old", "local", {}, daysAgo(400));
    const oldGate = store.appendEvent("gate.decided", "gate_old", "local", {}, daysAgo(400));
    const oldUnknown = store.appendEvent("budget.exceeded", "budget_old", "local", {}, daysAgo(400));
    const fresh = store.appendEvent("fragment.captured", "frg_fresh", "local", {}, daysAgo(2));

    const byDefault = store.listPurgeable("local", { before: cutoff }).map((row) => row.id);
    assert.deepEqual(byDefault, [oldIdea, oldFragment].sort());

    const withEvidence = store
      .listPurgeable("local", { before: cutoff, includeEvidence: true })
      .map((row) => row.id);
    assert.deepEqual(withEvidence, [oldGate, oldIdea, oldFragment].sort());

    // An unlisted type is never selected, with or without evidence.
    assert.ok(!byDefault.includes(oldUnknown));
    assert.ok(!withEvidence.includes(oldUnknown));
    // A row inside the window is never selected, and nothing was deleted.
    assert.ok(!byDefault.includes(fresh));
    assert.equal(store.listEvents("local").length, 5);
  } finally {
    store.close();
  }
});

test("an event exactly at the cutoff is not past the window", () => {
  const store = new Store(":memory:");
  try {
    const edge = store.appendEvent("fragment.captured", "frg_edge", "local", {}, "2026-09-03T00:00:00.000Z");
    assert.deepEqual(store.listPurgeable("local", { before: auditCutoff(90, NOW) }), []);
    const events = store.listEvents("local");
    assert.equal(events.length, 1);
    assert.equal(events.at(0)?.id, edge);
  } finally {
    store.close();
  }
});

test("the retention read path reports the proposed window and deletes nothing", () => {
  const store = new Store(":memory:");
  try {
    const old = store.appendEvent("fragment.captured", "frg_old", "local", {}, daysAgo(400));
    const fresh = store.appendEvent("fragment.captured", "frg_new", "local", {}, daysAgo(2));
    const report = store.auditRetention();
    assert.equal(report.window_days, AUDIT_RETENTION_DAYS_DEFAULT);
    assert.equal(report.window_days, 90);
    assert.equal(report.configured, false);
    assert.equal(report.purge, "off");
    assert.deepEqual(report.purgeable_types, [...PURGEABLE_EVENT_TYPES]);
    assert.deepEqual(report.evidence_types, [...EVIDENCE_EVENT_TYPES]);
    assert.deepEqual(report.retained_types, []);
    assert.deepEqual(store.listEvents("local").map((event) => event.id).sort(), [old, fresh].sort());
  } finally {
    store.close();
  }
});

test("a configured window is reported as configured", () => {
  const store = new Store(":memory:");
  try {
    const report = store.auditRetention({ windowDays: 30, configured: true });
    assert.equal(report.window_days, 30);
    assert.equal(report.configured, true);
    assert.equal(report.purge, "off");
  } finally {
    store.close();
  }
});

test("the window is read from the environment in one place", () => {
  assert.deepEqual(auditRetentionDays({}), {
    windowDays: AUDIT_RETENTION_DAYS_DEFAULT,
    configured: false,
  });
  assert.deepEqual(auditRetentionDays({ LATENT_AUDIT_RETENTION_DAYS: "" }), {
    windowDays: 90,
    configured: false,
  });
  assert.deepEqual(auditRetentionDays({ LATENT_AUDIT_RETENTION_DAYS: "   " }), {
    windowDays: 90,
    configured: false,
  });
  assert.deepEqual(auditRetentionDays({ LATENT_AUDIT_RETENTION_DAYS: "30" }), {
    windowDays: 30,
    configured: true,
  });
});

test("an unusable window is refused instead of silently defaulting", () => {
  for (const raw of ["0", "-5", "1.5", "ninety", String(AUDIT_RETENTION_DAYS_MAX + 1)]) {
    assert.throws(
      () => auditRetentionDays({ LATENT_AUDIT_RETENTION_DAYS: raw }),
      AuditRetentionError,
      `window ${JSON.stringify(raw)} was accepted`,
    );
  }
});

test("the cutoff is exactly one window before now", () => {
  assert.equal(auditCutoff(90, NOW), "2026-09-03T00:00:00.000Z");
  assert.equal(auditCutoff(1, NOW), "2026-12-01T00:00:00.000Z");
  assert.throws(() => auditCutoff(0), AuditRetentionError);
});

// Defect at 0a21ee0a: `auditRetentionDays` applies `AUDIT_RETENTION_DAYS_MAX` to
// the env value, but the store-level entry points do not: 36501 is silently
// accepted and 1e12 surfaces a bare `RangeError` from `toISOString`.
test("auditRetention and auditCutoff refuse a window above AUDIT_RETENTION_DAYS_MAX", () => {
  const store = new Store(":memory:");
  try {
    for (const windowDays of [AUDIT_RETENTION_DAYS_MAX + 1, 1e12]) {
      assert.throws(
        () => store.auditRetention({ windowDays }),
        (error: unknown) =>
          error instanceof AuditRetentionError && /36500/.test((error as Error).message),
        `auditRetention({ windowDays: ${windowDays} }) must throw AuditRetentionError naming the maximum`,
      );
      assert.throws(
        () => auditCutoff(windowDays),
        (error: unknown) => error instanceof AuditRetentionError,
        `auditCutoff(${windowDays}) must throw AuditRetentionError, not a bare RangeError`,
      );
    }
    // The boundary itself stays admissible.
    const atMax = store.auditRetention({ windowDays: AUDIT_RETENTION_DAYS_MAX });
    assert.equal(atMax.window_days, AUDIT_RETENTION_DAYS_MAX);
    assert.ok(!Number.isNaN(Date.parse(atMax.cutoff)), "the max window still yields a valid cutoff");
    assert.equal(
      auditCutoff(AUDIT_RETENTION_DAYS_MAX, NOW),
      new Date(NOW - AUDIT_RETENTION_DAYS_MAX * DAY).toISOString(),
    );
  } finally {
    store.close();
  }
});
