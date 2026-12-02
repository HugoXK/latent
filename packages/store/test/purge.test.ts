import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { Store } from "../src/index.js";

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
