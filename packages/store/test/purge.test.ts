import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { Store, auditCutoff, PURGEABLE_EVENT_TYPES } from "../src/index.js";

/**
 * A purge is a retention control: once it deletes an event, the `outbox` copy of
 * that event's payload has to go with it. `outbox.id` is the event id and there
 * is no foreign key, so nothing cascades by itself; `delivered_at` must not
 * matter, because an acked row is deleted no less than a pending one.
 */

const DAY = 24 * 60 * 60 * 1000;
const NOW = Date.parse("2026-12-02T00:00:00.000Z");

function daysAgo(days: number): string {
  return new Date(NOW - days * DAY).toISOString();
}

test("purge removes the outbox copy of every event it deletes, acked or not", () => {
  const dir = mkdtempSync(join(tmpdir(), "latent-purge-"));
  const path = join(dir, "purge.sqlite");
  try {
    const store = new Store(path);
    let fresh = "";
    const oldAcked = store.appendEvent("fragment.captured", "frg_old_acked", "local", { secret: "a" }, daysAgo(400));
    store.enqueueOutbox(oldAcked, "fragment.captured", "frg_old_acked", { secret: "a" }, daysAgo(400));
    const oldPending = store.appendEvent("fragment.captured", "frg_old_pending", "local", { secret: "b" }, daysAgo(400));
    store.enqueueOutbox(oldPending, "fragment.captured", "frg_old_pending", { secret: "b" }, daysAgo(400));
    fresh = store.appendEvent("fragment.captured", "frg_fresh", "local", { secret: "c" }, daysAgo(2));
    store.enqueueOutbox(fresh, "fragment.captured", "frg_fresh", { secret: "c" }, daysAgo(2));
    assert.equal(store.ackOutbox([oldAcked]), 1, "one purged row is acked, the other is still pending");

    const dry = store.purgeAuditEvents("local", { windowDays: 90, dryRun: true });
    assert.equal(dry.deleted, 0, "a dry run deletes no event");
    assert.equal(dry.would_delete, 2);

    const report = store.purgeAuditEvents("local", { windowDays: 90 });
    assert.equal(report.deleted, 2);
    const ids = store.listEvents("local").map((event) => event.id);
    assert.ok(!ids.includes(oldAcked), "the acked old event was deleted");
    assert.ok(!ids.includes(oldPending), "the pending old event was deleted");
    assert.ok(ids.includes(fresh), "a row inside the window was not deleted");
    store.close();

    const raw = new DatabaseSync(path);
    try {
      assert.equal(
        raw.prepare("PRAGMA foreign_key_list(outbox)").all().length,
        0,
        "no FK cascades today, so the purge delete has to be explicit",
      );
      const remaining = raw
        .prepare("SELECT id FROM outbox ORDER BY id")
        .all() as unknown as Array<{ id: string }>;
      assert.deepEqual(
        remaining.map((row) => row.id),
        [fresh],
        "the outbox copy of a purged event survived the purge",
      );
      const orphans = raw
        .prepare(
          "SELECT count(*) AS c FROM outbox o LEFT JOIN events e ON e.id = o.event_id WHERE e.id IS NULL",
        )
        .get() as unknown as { c: number };
      assert.equal(orphans.c, 0, "an outbox row references an event that no longer exists");
      const payloads = (raw.prepare("SELECT payload FROM outbox").all() as unknown as Array<{ payload: string }>)
        .map((row) => row.payload)
        .join("");
      assert.ok(!payloads.includes('"secret":"a"'), "the purged payload text is gone");
      assert.ok(!payloads.includes('"secret":"b"'), "the purged payload text is gone");
    } finally {
      raw.close();
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

/**
 * #283 Security: the cutoff is compared as a moment, not as text. `appendEvent`
 * stores `at` verbatim and the column is TEXT, so a valid RFC 3339 instant that
 * carries an offset can sort *before* the cutoff while being later in time.
 */
function inOffset(instant: Date, hours: number): string {
  const local = new Date(instant.getTime() + hours * 60 * 60 * 1000);
  const sign = hours < 0 ? "-" : "+";
  return `${local.toISOString().slice(0, -1)}${sign}${String(Math.abs(hours)).padStart(2, "0")}:00`;
}

test("a fresh event written with a UTC offset survives a 90-day purge", () => {
  const dir = mkdtempSync(join(tmpdir(), "latent-purge-offset-"));
  const path = join(dir, "purge.sqlite");
  try {
    const store = new Store(path);
    // One hour *inside* the window, written as the same instant at -05:00: the
    // date-time text is smaller than the cutoff, the instant is not.
    const cutoff = Date.parse(auditCutoff(90));
    const at = inOffset(new Date(cutoff + 60 * 60 * 1000), -5);
    const id = store.appendEvent("fragment.captured", "frg_offset", "local", { secret: "o" }, at);
    const report = store.purgeAuditEvents("local", { windowDays: 90 });
    assert.equal(report.deleted, 0, `an event one hour inside the window was deleted: ${at}`);
    assert.ok(
      store.listEvents("local", "frg_offset").some((event) => event.id === id),
      "an offset timestamp inside the window must not be purged",
    );
    store.close();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("an event at exactly the cutoff is not selected, and a second earlier is", () => {
  const dir = mkdtempSync(join(tmpdir(), "latent-purge-boundary-"));
  const path = join(dir, "purge.sqlite");
  try {
    const store = new Store(path);
    // A cutoff that itself carries no milliseconds, so "exactly at the cutoff"
    // has a textual form at all: with a millisecond cutoff the seconds-precision
    // text is genuinely older and selecting it is correct.
    const cutoff = "2026-09-03T00:00:00Z";
    const sameInstant = store.appendEvent(
      "fragment.captured",
      "frg_same_instant",
      "local", {},
      "2026-09-02T19:00:00-05:00",
    );
    const sameText = store.appendEvent("fragment.captured", "frg_same_text", "local", {}, cutoff);
    // The same instant written with an explicit `+00:00` offset: textually it is
    // *smaller* than the `Z` cutoff ("+" sorts before "Z"), so a string compare
    // would select it while `julianday()` does not. The `Z` row above cannot
    // catch that (#283 debt D1).
    const sameInstantOffset = store.appendEvent(
      "fragment.captured",
      "frg_same_instant_offset",
      "local", {},
      "2026-09-03T00:00:00+00:00",
    );
    const older = store.appendEvent(
      "fragment.captured",
      "frg_older",
      "local", {},
      "2026-09-02T23:59:59Z",
    );
    const selected = store
      .listPurgeable("local", { before: cutoff })
      .map((row) => row.id);
    assert.ok(
      !selected.includes(sameInstant),
      "an event at exactly the cutoff, written with an offset, was selected for deletion",
    );
    assert.ok(!selected.includes(sameText), "an event whose text equals the cutoff was selected");
    assert.ok(
      !selected.includes(sameInstantOffset),
      "an event at exactly the cutoff, written with +00:00, was selected",
    );
    assert.ok(selected.includes(older), "the control row one second older was not selected");
    store.close();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("the purge keeps evidence-bearing types unless includeEvidence is set", () => {
  const dir = mkdtempSync(join(tmpdir(), "latent-purge-evidence-"));
  const path = join(dir, "purge.sqlite");
  try {
    const store = new Store(path);
    const old = daysAgo(400);
    const gate = store.appendEvent("gate.decided", "idea_evd", "local", {}, old);
    const refused = store.appendEvent("biosafety.refused", "idea_evd", "local", {}, old);
    const normal = store.appendEvent("fragment.captured", "frg_evd", "local", {}, old);

    const plain = store.purgeAuditEvents("local", { windowDays: 90 });
    assert.equal(plain.would_delete, 1, "default purge selects only the non-evidence event");
    assert.equal(plain.deleted, 1);
    const kept = store.listEvents("local").map((event) => event.id);
    assert.ok(kept.includes(gate), "gate.decided is retained by default");
    assert.ok(kept.includes(refused), "biosafety.refused is retained by default");
    assert.ok(!kept.includes(normal), "the non-evidence event was purged");

    const withEvidence = store.purgeAuditEvents("local", { windowDays: 90, includeEvidence: true });
    assert.equal(withEvidence.deleted, 2, "includeEvidence deletes both evidence rows");
    assert.deepEqual(store.listEvents("local"), []);
    store.close();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("purge deletes a delivery row by event_id even when the row's id differs", () => {
  const dir = mkdtempSync(join(tmpdir(), "latent-purge-detached-"));
  const path = join(dir, "purge.sqlite");
  try {
    const store = new Store(path);
    const old = store.appendEvent("fragment.captured", "frg_detached", "local", { n: 1 }, daysAgo(400));
    store.close();
    // The schema declares `id` and `event_id` independently; `outbox.id =
    // event_id` is only `enqueueOutbox()`'s convention. A purge that matches the
    // row's own `id` would leave this delivery row behind (#283 debt D3).
    const raw = new DatabaseSync(path);
    try {
      raw
        .prepare(
          "INSERT INTO outbox (id, event_id, type, subject, payload, created_at, delivered_at) VALUES (?, ?, ?, ?, ?, ?, ?)",
        )
        .run("ob_detached_id", old, "fragment.captured", "frg_detached", '{"n":1}', daysAgo(400), null);
    } finally {
      raw.close();
    }
    const reopening = new Store(path);
    try {
      assert.equal(reopening.purgeAuditEvents("local", { windowDays: 90 }).deleted, 1);
    } finally {
      reopening.close();
    }
    const after = new DatabaseSync(path);
    try {
      const left = after
        .prepare("SELECT count(*) AS c FROM outbox WHERE event_id = ?")
        .get(old) as unknown as { c: number };
      assert.equal(left.c, 0, "the delivery row outlived its event because the purge matched on id");
    } finally {
      after.close();
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

function purgeCounts(path: string): {
  events: number;
  outbox: number;
  delivered: number;
  orphans: number;
} {
  const raw = new DatabaseSync(path);
  try {
    const count = (sql: string): number =>
      Number((raw.prepare(sql).get() as { n: number | bigint } | undefined)?.n ?? -1);
    return {
      events: count("SELECT COUNT(*) AS n FROM events"),
      outbox: count("SELECT COUNT(*) AS n FROM outbox"),
      delivered: count("SELECT COUNT(*) AS n FROM outbox WHERE delivered_at IS NOT NULL"),
      orphans: count(
        "SELECT COUNT(*) AS n FROM outbox o LEFT JOIN events e ON e.id = o.event_id WHERE e.id IS NULL",
      ),
    };
  } finally {
    raw.close();
  }
}

test("a purge over more than SQLite's variable ceiling deletes exactly its selection", () => {
  const dir = mkdtempSync(join(tmpdir(), "latent-purge-ceiling-"));
  const path = join(dir, "purge.sqlite");
  try {
    // Create the schema with the store's own migrations, then bulk-load the
    // fixture in one explicit transaction: more purgeable rows than SQLite's
    // variable ceiling, plus rows the purge must keep.
    const initialize = new Store(path);
    initialize.close();

    const old = new Date(Date.now() - 400 * DAY).toISOString();
    const fresh = new Date(Date.now() - 2 * DAY).toISOString();
    const purgeableFragments = 33_000;
    const raw = new DatabaseSync(path);
    try {
      raw.exec("BEGIN");
      const insertEvent = raw.prepare(
        "INSERT INTO events (id, at, type, subject, data, owner_id) VALUES (?, ?, ?, ?, ?, ?)",
      );
      const insertOutbox = raw.prepare(
        "INSERT INTO outbox (id, event_id, type, subject, payload, created_at, delivered_at) VALUES (?, ?, ?, ?, ?, ?, ?)",
      );
      const add = (id: string, at: string, type: string, owner: string): void => {
        insertEvent.run(id, at, type, `subject_${id}`, JSON.stringify({ id }), owner);
        insertOutbox.run(id, id, type, `subject_${id}`, JSON.stringify({ id }), at, null);
      };
      for (let i = 0; i < purgeableFragments; i += 1) {
        add(`evt_purge_${i}`, old, "fragment.captured", "local");
      }
      add("evt_purge_idea_1", old, "idea.developed", "local");
      add("evt_purge_idea_2", old, "idea.developed", "local");
      add("evt_purge_brief_1", old, "brief.compiled", "local");
      add("evt_kept_protected", old, "idea.revised", "local");
      add("evt_kept_evidence_gate", old, "gate.decided", "local");
      add("evt_kept_evidence_refused", old, "biosafety.refused", "local");
      add("evt_kept_fresh", fresh, "fragment.captured", "local");
      add("evt_kept_other_owner", old, "fragment.captured", "other");
      // The selected event's delivery row was already acked; an acked row must
      // go with its event just like a pending one.
      raw.prepare("UPDATE outbox SET delivered_at = ? WHERE event_id = ?").run(old, "evt_purge_0");
      raw.exec("COMMIT");
    } finally {
      raw.close();
    }

    const store = new Store(path);
    try {
      const before = purgeCounts(path);
      assert.equal(before.events, purgeableFragments + 8);
      assert.equal(before.outbox, purgeableFragments + 8);
      assert.equal(before.delivered, 1);
      assert.equal(before.orphans, 0);

      const dry = store.purgeAuditEvents("local", { windowDays: 90, dryRun: true });
      assert.equal(dry.deleted, 0, "a dry run deleted an event");
      assert.equal(dry.would_delete, purgeableFragments + 3);
      assert.deepEqual(dry.by_type, {
        "fragment.captured": purgeableFragments,
        "idea.developed": 2,
        "brief.compiled": 1,
      });
      assert.equal(dry.include_evidence, false);
      assert.deepEqual(purgeCounts(path), before, "a dry run changed a row count");

      const report = store.purgeAuditEvents("local", { windowDays: 90 });
      assert.equal(report.deleted, purgeableFragments + 3);
      assert.equal(report.deleted, report.would_delete);
      assert.deepEqual(report.by_type, dry.by_type);
      assert.equal(report.window_days, 90);
      assert.equal(report.dry_run, false);
      assert.equal(report.include_evidence, false);
      assert.deepEqual(report.purgeable_types, [...PURGEABLE_EVENT_TYPES]);
      assert.deepEqual(report.retained_types, ["idea.revised"]);
      assert.deepEqual(
        store.listEvents("local").map((event) => event.id).sort(),
        [
          "evt_kept_evidence_gate",
          "evt_kept_evidence_refused",
          "evt_kept_fresh",
          "evt_kept_protected",
        ],
      );
      assert.deepEqual(
        store.listEvents("other").map((event) => event.id),
        ["evt_kept_other_owner"],
      );
      assert.deepEqual(
        store
          .drainOutbox(10)
          .map((row) => row.event_id)
          .sort(),
        [
          "evt_kept_evidence_gate",
          "evt_kept_evidence_refused",
          "evt_kept_fresh",
          "evt_kept_other_owner",
          "evt_kept_protected",
        ],
        "an outbox row survived for a purged event or vanished for a kept one",
      );
    } finally {
      store.close();
    }

    const after = purgeCounts(path);
    assert.equal(after.events, 5, "the purge did not delete exactly the selected events");
    assert.equal(after.outbox, 5, "the purge did not delete exactly the selected outbox rows");
    assert.equal(after.delivered, 0, "the acked row for a purged event survived");
    assert.equal(after.orphans, 0, "an outbox row points at a purged event");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
