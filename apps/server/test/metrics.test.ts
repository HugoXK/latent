import test from "node:test";
import assert from "node:assert/strict";
import { buildServer } from "../src/index.js";
import { createMetrics } from "../src/metrics.js";
import { Store } from "@latent/store";

// #205 AC1/AC2: counters are only worth having if a scrape can read them, so the
// test drives a real request through the app and reads the rendered text.

function scrape(text: string, name: string, labels: Record<string, string> = {}): number | undefined {
  const wanted = Object.entries(labels)
    .map(([key, value]) => `${key}="${value}"`)
    .sort()
    .join(",");
  for (const line of text.split("\n")) {
    if (!line.startsWith(name)) continue;
    const match = /^([a-z_]+)(?:\{(.*)\})? (\d+(?:\.\d+)?)$/.exec(line);
    if (match === null) continue;
    const got = (match[2] ?? "")
      .split(",")
      .filter((pair) => pair !== "")
      .sort()
      .join(",");
    if (match[1] === name && got === wanted) return Number(match[3]);
  }
  return undefined;
}

test("GET /metrics reports the request that was just served", async () => {
  const app = buildServer({ auth: "off", store: new Store(":memory:") });
  try {
    await app.inject({ method: "GET", url: "/healthz" });
    const res = await app.inject({ method: "GET", url: "/metrics" });
    assert.equal(res.statusCode, 200);
    assert.match(res.headers["content-type"] as string, /text\/plain/);
    const body = res.body;
    assert.equal(scrape(body, "http_requests_total", { route: "/healthz", status: "200" }), 1);
    // The scrape itself is a request too; counting it would make the number
    // depend on how often it is read.
    assert.equal(scrape(body, "http_requests_total", { route: "/metrics", status: "200" }), undefined);
  } finally {
    await app.close();
  }
});

test("a 4xx is counted under its own status and no fragment content leaks", async () => {
  const store = new Store(":memory:");
  store.putFragment(
    {
      id: "frg_metrics0001",
      captured_at: "2026-12-04T00:00:00.000Z",
      kind: "text",
      content: "SECRET-FRAGMENT-BODY-9f2c",
      privacy: "private",
    },
    "local",
  );
  const app = buildServer({ auth: "off", store });
  try {
    await app.inject({ method: "GET", url: "/v1/fragments/does-not-exist" });
    const body = (await app.inject({ method: "GET", url: "/metrics" })).body;
    assert.equal(scrape(body, "http_requests_total", { route: "/v1/fragments/:id", status: "404" }), 1);
    assert.ok(!body.includes("SECRET-FRAGMENT-BODY-9f2c"), "metrics must not carry content");
  } finally {
    await app.close();
  }
});

test("the histogram exposes buckets, sum and count, and p95 comes from them", () => {
  const metrics = createMetrics();
  for (const ms of [10, 40, 60, 200, 900, 4000]) metrics.httpRequest("/x", 200, ms);
  const text = metrics.render();
  assert.equal(scrape(text, "http_request_duration_ms_count", { route: "/x" }), 6);
  assert.equal(scrape(text, "http_request_duration_ms_sum", { route: "/x" }), 5210);
  assert.equal(
    scrape(text, "http_request_duration_ms_bucket", { route: "/x", le: "250" }),
    4,
    "10,40,60,200 are at or below 250",
  );
  assert.equal(
    scrape(text, "http_request_duration_ms_bucket", { route: "/x", le: "+Inf" }),
    6,
  );
  // 6 samples cover ranks 1..6; the 95th percentile is rank 6 (4000 ms), which
  // is past the last finite bucket, so there is no honest number to report.
  assert.equal(metrics.p95("/x"), null);
});

test("p95 is the upper bound of the bucket that covers the rank", () => {
  const metrics = createMetrics();
  for (const ms of [10, 40, 60, 200]) metrics.httpRequest("/light", 200, ms);
  // rank = ceil(0.95 * 4) = 4 → 200 ms → the 250 ms bucket.
  assert.equal(metrics.p95("/light"), 250);
});

test("an empty histogram has no p95 instead of a fake zero", () => {
  const metrics = createMetrics();
  assert.equal(metrics.p95("/never"), null);
  assert.equal(metrics.render().includes("http_request_duration_ms_count{route=\"/never\"}"), false);
});
