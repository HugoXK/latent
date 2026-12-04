import test from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { spawn, spawnSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { computeSlo, parseMetrics } from "../src/slo.js";

const root = fileURLToPath(new URL("../../../", import.meta.url));
const cli = join(root, "apps/cli/src/index.ts");

function run(args: string[], env: Record<string, string> = {}) {
  const dir = mkdtempSync(join(tmpdir(), "latent-slo-"));
  try {
    return spawnSync(process.execPath, ["--import", "tsx", cli, ...args], {
      cwd: root,
      env: {
        ...process.env,
        LATENT_DB_PATH: join(dir, "latent.sqlite"),
        LATENT_RECONSTRUCTOR: "template",
        ...env,
      },
      encoding: "utf8",
    });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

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

test("--url is a registered flag, and a dead endpoint is UNREACHABLE rather than a typo", () => {
  // #205 review B1: `ops` was missing from COMMAND_FLAGS, VALUE_FLAGS and
  // GROUPED_COMMANDS, so the only documented flag was refused as UNKNOWN_FLAG
  // and `docs/ops/slo.md` documented an invocation that could not run.
  const refused = run(["ops", "slo", "--url", "http://127.0.0.1:1", "--json"]);
  assert.equal(refused.status, 1, refused.stderr);
  assert.equal(refused.stdout, "", "a refusal writes nothing to stdout");
  const envelope = JSON.parse(refused.stderr.trim()) as {
    ok: boolean;
    command: string;
    error: { code: string; message: string };
  };
  assert.equal(envelope.ok, false);
  assert.equal(envelope.command, "ops slo", "a two-word command reports both words");
  assert.equal(envelope.error.code, "UNREACHABLE");
  assert.match(envelope.error.message, /metrics endpoint did not answer at http:\/\/127\.0\.0\.1:1\/metrics/);
});

async function runAsync(args: string[], env: Record<string, string> = {}) {
  // `spawnSync` would block this process's event loop, and the fixture server
  // below lives in it: the CLI would time out waiting for a socket nobody is
  // accepting. Spawn, collect, then assert.
  const dir = mkdtempSync(join(tmpdir(), "latent-slo-"));
  try {
    return await new Promise<{ status: number | null; stdout: string; stderr: string }>(
      (resolve, reject) => {
        const child = spawn(process.execPath, ["--import", "tsx", cli, ...args], {
          cwd: root,
          env: {
            ...process.env,
            LATENT_DB_PATH: join(dir, "latent.sqlite"),
            LATENT_RECONSTRUCTOR: "template",
            ...env,
          },
        });
        let stdout = "";
        let stderr = "";
        child.stdout.on("data", (chunk) => (stdout += String(chunk)));
        child.stderr.on("data", (chunk) => (stderr += String(chunk)));
        child.on("error", reject);
        child.on("close", (status) => resolve({ status, stdout, stderr }));
      },
    );
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

test("the command reads a live exposition, and a metrics URL is not doubled", async () => {
  const server = createServer((request, response) => {
    if (request.url !== "/metrics") {
      response.statusCode = 404;
      response.end("not found");
      return;
    }
    response.setHeader("content-type", "text/plain; version=0.0.4");
    response.end(SCRAPE);
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  try {
    const address = server.address();
    assert.ok(address !== null && typeof address === "object");
    const base = `http://127.0.0.1:${address.port}`;
    const direct = await runAsync(["ops", "slo", "--url", base, "--json"]);
    assert.equal(direct.status, 0, direct.stderr);
    const reading = JSON.parse(direct.stdout.trim()) as {
      command: string;
      data: { requests: number; availability: number; p95_ms: number | null };
    };
    assert.equal(reading.command, "ops slo");
    assert.equal(reading.data.requests, 10);
    assert.equal(reading.data.availability, 0.9);
    assert.equal(reading.data.p95_ms, 1000);

    // N3: handing the endpoint itself must not become `/metrics/metrics`.
    const endpoint = await runAsync(["ops", "slo", "--url", `${base}/metrics`, "--json"]);
    assert.equal(endpoint.status, 0, endpoint.stderr);
    const same = JSON.parse(endpoint.stdout.trim()) as { data: { requests: number } };
    assert.equal(same.data.requests, 10);
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});
