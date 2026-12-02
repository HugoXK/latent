import test from "node:test";
import assert from "node:assert/strict";
import {
  AUDIT_RETENTION_DAYS_DEFAULT,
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
test("opening a store deletes nothing, however old the rows are", () => {
  const store = new Store(":memory:");
  try {
    const ancient = store.appendEvent("fragment.captured", "frg_ancient", {}, daysAgo(4000));
    assert.deepEqual(
      store.listEvents().map((event) => event.id),
      [ancient],
    );
  } finally {
    store.close();
  }
});

test("the retention read path reports the proposed window and deletes nothing", () => {
  const store = new Store(":memory:");
  try {
    const old = store.appendEvent("fragment.captured", "frg_old", {}, daysAgo(400));
    const fresh = store.appendEvent("fragment.captured", "frg_new", {}, daysAgo(2));
    const report = store.auditRetention();
    assert.equal(report.window_days, AUDIT_RETENTION_DAYS_DEFAULT);
    assert.equal(report.window_days, 90);
    assert.equal(report.configured, false);
    assert.equal(report.purge, "off");
    assert.deepEqual(report.purgeable_types, [...PURGEABLE_EVENT_TYPES]);
    assert.deepEqual(report.retained_types, [...EVIDENCE_EVENT_TYPES]);
    assert.deepEqual(store.listEvents().map((event) => event.id).sort(), [old, fresh].sort());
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
  for (const raw of ["0", "-5", "1.5", "ninety"]) {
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
