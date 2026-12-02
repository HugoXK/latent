import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { Store, auditCutoff } from "../src/index.js";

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
    const oldAcked = store.appendEvent("fragment.captured", "frg_old_acked", { secret: "a" }, daysAgo(400));
    store.enqueueOutbox(oldAcked, "fragment.captured", "frg_old_acked", { secret: "a" }, daysAgo(400));
    const oldPending = store.appendEvent("fragment.captured", "frg_old_pending", { secret: "b" }, daysAgo(400));
    store.enqueueOutbox(oldPending, "fragment.captured", "frg_old_pending", { secret: "b" }, daysAgo(400));
    fresh = store.appendEvent("fragment.captured", "frg_fresh", { secret: "c" }, daysAgo(2));
    store.enqueueOutbox(fresh, "fragment.captured", "frg_fresh", { secret: "c" }, daysAgo(2));
    assert.equal(store.ackOutbox([oldAcked]), 1, "one purged row is acked, the other is still pending");

    const dry = store.purgeAuditEvents({ windowDays: 90, dryRun: true });
    assert.equal(dry.deleted, 0, "a dry run deletes no event");
    assert.equal(dry.would_delete, 2);

    const report = store.purgeAuditEvents({ windowDays: 90 });
    assert.equal(report.deleted, 2);
    const ids = store.listEvents().map((event) => event.id);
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
    const id = store.appendEvent("fragment.captured", "frg_offset", { secret: "o" }, at);
    const report = store.purgeAuditEvents({ windowDays: 90 });
    assert.equal(report.deleted, 0, `an event one hour inside the window was deleted: ${at}`);
    assert.ok(
      store.listEvents("frg_offset").some((event) => event.id === id),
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
      {},
      "2026-09-02T19:00:00-05:00",
    );
    const sameText = store.appendEvent("fragment.captured", "frg_same_text", {}, cutoff);
    const older = store.appendEvent(
      "fragment.captured",
      "frg_older",
      {},
      "2026-09-02T23:59:59Z",
    );
    const selected = store
      .listPurgeable({ before: cutoff })
      .map((row) => row.id);
    assert.ok(
      !selected.includes(sameInstant),
      "an event at exactly the cutoff, written with an offset, was selected for deletion",
    );
    assert.ok(!selected.includes(sameText), "an event whose text equals the cutoff was selected");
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
    const gate = store.appendEvent("gate.decided", "idea_evd", {}, old);
    const refused = store.appendEvent("biosafety.refused", "idea_evd", {}, old);
    const normal = store.appendEvent("fragment.captured", "frg_evd", {}, old);

    const plain = store.purgeAuditEvents({ windowDays: 90 });
    assert.equal(plain.would_delete, 1, "default purge selects only the non-evidence event");
    assert.equal(plain.deleted, 1);
    const kept = store.listEvents().map((event) => event.id);
    assert.ok(kept.includes(gate), "gate.decided is retained by default");
    assert.ok(kept.includes(refused), "biosafety.refused is retained by default");
    assert.ok(!kept.includes(normal), "the non-evidence event was purged");

    const withEvidence = store.purgeAuditEvents({ windowDays: 90, includeEvidence: true });
    assert.equal(withEvidence.deleted, 2, "includeEvidence deletes both evidence rows");
    assert.deepEqual(store.listEvents(), []);
    store.close();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
