import test from "node:test";
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import type { FastifyInstance } from "fastify";
import { buildServer } from "../src/index.js";
import type { AuthOption } from "../src/auth.js";
import { Store } from "@latent/store";
import type { Principal } from "@latent/core";

/**
 * `#575`: the read surface over the queue. The interesting cases are the
 * cursor (two rows in the same millisecond), the typed refusals (a zero limit is
 * a caller mistake, not an empty page) and the scope (a fragment-only token
 * must not read the runtime's jobs).
 */

const AT = "2026-12-07T02:00:00.000Z";

function server(
  auth: AuthOption,
  store = new Store(":memory:"),
): { app: FastifyInstance; store: Store } {
  return { app: buildServer({ store, auth, host: "127.0.0.1", port: 4311 }), store };
}

function token(): string {
  return randomBytes(32).toString("base64url");
}

function bearer(value: string): { authorization: string } {
  return { authorization: `Bearer ${value}` };
}

interface Job {
  id: string;
  kind: string;
  key: string;
  status: string;
  attempts: number;
  updated_at: string;
}

function seed(store: Store, keys: string[], at: string) {
  return keys.map((key) => store.submitJob({ kind: "incubate", key, at: new Date(at) }));
}

test("GET /v1/jobs lists newest-first, filters by status and pages with a cursor", async () => {
  const store = new Store(":memory:");
  const { app } = server("off", store);
  try {
    const jobs = seed(store, ["idea_a", "idea_b", "idea_c", "idea_d"], "2026-12-01T00:00:00.000Z");
    const first = jobs[0]!;
    const second = jobs[1]!;
    const third = jobs[2]!;
    const fourth = jobs[3]!;
    store.transitionJob(first.id, "running", new Date("2026-12-02T00:00:00.000Z"));
    store.transitionJob(second.id, "running", new Date("2026-12-03T00:00:00.000Z"));
    store.transitionJob(second.id, "done", new Date("2026-12-04T00:00:00.000Z"));
    store.transitionJob(third.id, "failed", new Date("2026-12-05T00:00:00.000Z"), "model timeout");

    const listed = await app.inject({ method: "GET", url: "/v1/jobs?limit=2" });
    assert.equal(listed.statusCode, 200, listed.body);
    const firstPage = listed.json() as { items: Job[]; next_cursor: string | null };
    assert.equal(firstPage.items.length, 2);
    assert.equal(firstPage.items[0]?.id, third.id);
    assert.equal(firstPage.items[1]?.id, second.id);
    assert.ok(firstPage.next_cursor);

    const next = await app.inject({
      method: "GET",
      url: `/v1/jobs?limit=2&before=${encodeURIComponent(firstPage.next_cursor!)}`,
    });
    assert.equal(next.statusCode, 200, next.body);
    const secondPage = next.json() as { items: Job[]; next_cursor: string | null };
    assert.deepEqual(
      secondPage.items.map((job) => job.id),
      [first.id, fourth.id],
    );
    assert.equal(secondPage.next_cursor, null);

    const running = await app.inject({ method: "GET", url: "/v1/jobs?status=running" });
    assert.equal(running.statusCode, 200);
    assert.deepEqual(
      (running.json() as { items: Job[] }).items.map((job) => job.id),
      [first.id],
    );

    const failed = await app.inject({ method: "GET", url: "/v1/jobs?status=failed" });
    assert.equal(failed.statusCode, 200);
    const failedJob = (failed.json() as { items: Job[] }).items[0]!;
    assert.equal(failedJob.id, third.id);
    assert.equal(failedJob.status, "failed");

    const one = await app.inject({ method: "GET", url: `/v1/jobs/${third.id}` });
    assert.equal(one.statusCode, 200);
    const body = one.json() as Job & { error: string | null };
    assert.deepEqual(body, failedJob);
    assert.equal(body.error, "model timeout");
  } finally {
    await app.close();
    store.close();
  }
});

test("a full page at the maximum limit still reports the next cursor", async () => {
  const store = new Store(":memory:");
  const { app } = server("off", store);
  try {
    // 201 rows: one more than the page ceiling. The handler used to probe with
    // `limit + 1`, which the store clamped back to 200, so this page reported
    // `next_cursor: null` and the 201st row was never read.
    for (let index = 0; index < 201; index += 1) {
      store.submitJob({
        kind: "incubate",
        key: `idea_${String(index).padStart(3, "0")}`,
        at: new Date(Date.UTC(2026, 11, 1, 0, 0, index)),
      });
    }
    const first = await app.inject({ method: "GET", url: "/v1/jobs?limit=200" });
    assert.equal(first.statusCode, 200, first.body);
    const firstPage = first.json() as { items: Job[]; next_cursor: string | null };
    assert.equal(firstPage.items.length, 200);
    assert.ok(firstPage.next_cursor, "a 200-row page with a 201st row must hand back a cursor");

    const rest = await app.inject({
      method: "GET",
      url: `/v1/jobs?limit=200&before=${encodeURIComponent(firstPage.next_cursor!)}`,
    });
    assert.equal(rest.statusCode, 200, rest.body);
    const lastPage = rest.json() as { items: Job[]; next_cursor: string | null };
    assert.equal(lastPage.items.length, 1);
    assert.equal(lastPage.next_cursor, null);

    const seen = [...firstPage.items, ...lastPage.items].map((job) => job.id);
    assert.equal(seen.length, 201);
    assert.equal(new Set(seen).size, 201, "every row is read exactly once at the ceiling");
  } finally {
    await app.close();
    store.close();
  }
});

test("the cursor does not skip or repeat two jobs that share a timestamp", async () => {
  const store = new Store(":memory:");
  const { app } = server("off", store);
  try {
    const seeded = seed(store, ["same_1", "same_2", "same_3", "same_4"], AT);
    const seen: string[] = [];
    let before: string | null = null;
    for (let page = 0; page < 4; page += 1) {
      const url: string =
        before === null
          ? "/v1/jobs?limit=1"
          : `/v1/jobs?limit=1&before=${encodeURIComponent(before)}`;
      const response = await app.inject({ method: "GET", url });
      assert.equal(response.statusCode, 200, response.body);
      const body = response.json() as { items: Job[]; next_cursor: string | null };
      assert.equal(body.items.length, 1);
      seen.push(body.items[0]!.id);
      before = body.next_cursor;
      if (before === null) break;
    }
    assert.equal(before, null);
    assert.deepEqual(
      [...seen].sort(),
      seeded.map((job) => job.id).sort(),
      "every seeded job appears exactly once",
    );
    assert.equal(new Set(seen).size, seen.length);
  } finally {
    await app.close();
    store.close();
  }
});

test("an unknown status, limit or cursor is a typed 400; an unknown id is 404", async () => {
  const store = new Store(":memory:");
  const { app } = server("off", store);
  try {
    for (const [url, code] of [
      ["/v1/jobs?status=exploded", "INVALID_STATUS"],
      ["/v1/jobs?limit=0", "INVALID_LIMIT"],
      ["/v1/jobs?limit=1000", "INVALID_LIMIT"],
      ["/v1/jobs?limit=abc", "INVALID_LIMIT"],
      ["/v1/jobs?before=not-a-cursor", "INVALID_CURSOR"],
    ] as const) {
      const response = await app.inject({ method: "GET", url });
      assert.equal(response.statusCode, 400, url);
      assert.equal((response.json() as { error: { code: string } }).error.code, code, url);
    }

    const missing = await app.inject({ method: "GET", url: "/v1/jobs/job_missing" });
    assert.equal(missing.statusCode, 404);
    assert.equal(
      (missing.json() as { error: { code: string } }).error.code,
      "JOB_NOT_FOUND",
    );
  } finally {
    await app.close();
    store.close();
  }
});

test("reading jobs needs jobs:read, not any read scope", async () => {
  const store = new Store(":memory:");
  const fragmentToken = token();
  const jobToken = token();
  const fragmentReader: Principal = {
    id: "prn_jobs_fragment",
    kind: "agent",
    ownerId: "local",
    scopes: ["fragments:read"],
    createdAt: AT,
  };
  const jobReader: Principal = {
    id: "prn_jobs_reader",
    kind: "agent",
    ownerId: "local",
    scopes: ["jobs:read"],
    createdAt: AT,
  };
  store.putPrincipal(fragmentReader);
  store.putPrincipal(jobReader);
  store.putToken({ principalId: fragmentReader.id, token: fragmentToken, at: AT });
  store.putToken({ principalId: jobReader.id, token: jobToken, at: AT });
  const { app } = server({ token: token() }, store);
  try {
    const denied = await app.inject({
      method: "GET",
      url: "/v1/jobs",
      headers: bearer(fragmentToken),
    });
    assert.equal(denied.statusCode, 403);
    assert.equal((denied.json() as { error: { code: string } }).error.code, "SCOPE_DENIED");

    const allowed = await app.inject({
      method: "GET",
      url: "/v1/jobs",
      headers: bearer(jobToken),
    });
    assert.equal(allowed.statusCode, 200);
  } finally {
    await app.close();
    store.close();
  }
});
