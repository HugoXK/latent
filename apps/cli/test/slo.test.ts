import test from "node:test";
import assert from "node:assert/strict";
import { computeSlo, parseMetrics } from "../src/slo.js";

const SCRAPE = `# HELP http_requests_total HTTP requests served, by route and status.
# TYPE http_requests_total counter
http_requests_total{route="/metrics",status="200"} 7
http_requests_total{route="/v1/ideas",status="200"} 9
http_requests_total{route="/v1/ideas",status="500"} 1
# TYPE http_request_duration_ms histogram
http_request_duration_ms_bucket{route="/v1/ideas",le="50"} 2
http_request_duration_ms_bucket{route="/v1/ideas",le="250"} 7
http_request_duration_ms_bucket{route="/v1/ideas",le="1000"} 10
http_request_duration_ms_bucket{route="/v1/ideas",le="+Inf"} 10
http_request_duration_ms_sum{route="/v1/ideas"} 4210
http_request_duration_ms_count{route="/v1/ideas"} 10
`;

test("the scrape is read, /metrics excluded, and every SLO key is present", () => {
  const reading = computeSlo(SCRAPE, 12.5, "2026-12-04T16:00:00.000Z");
  assert.equal(reading.requests, 10, "the seven /metrics scrapes are not requests to judge");
  assert.equal(reading.availability, 0.9);
  assert.equal(reading.error_rate, 0.1);
  assert.equal(reading.p95_ms, 1000, "rank 10 is covered by the 1000 ms bucket");
  assert.equal(reading.cost_cny, 12.5);
  assert.deepEqual(Object.keys(reading.targets).sort(), [
    "availability",
    "cost_cny",
    "error_rate",
    "p95_ms",
  ]);
});

test("an empty scrape is null, never a perfect score", () => {
  const reading = computeSlo("", 0, "2026-12-04T16:00:00.000Z");
  assert.equal(reading.requests, 0);
  assert.equal(reading.availability, null);
  assert.equal(reading.error_rate, null);
  assert.equal(reading.p95_ms, null);
});

test("a p95 past the last finite bucket is null, not the last bucket", () => {
  const slow = `http_requests_total{route="/a",status="200"} 4
http_request_duration_ms_bucket{route="/a",le="1000"} 1
http_request_duration_ms_bucket{route="/a",le="2500"} 3
http_request_duration_ms_bucket{route="/a",le="+Inf"} 4
`;
  const reading = computeSlo(slow, 0, "2026-12-04T16:00:00.000Z");
  assert.equal(reading.p95_ms, null);
});

test("malformed lines are skipped instead of guessed", () => {
  const { requests } = parseMetrics("http_requests_total{route=\"/a\",status=\"200\"} notanumber\n");
  assert.deepEqual(requests, []);
});
