import test from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { request as httpRequest } from "node:http";
import { buildServer } from "../src/index.js";
import { Store } from "@latent/store";

/**
 * `#169` AC3/AC4 — a request that never finishes and a process that is told to
 * stop. Both are lifecycle promises, so both are checked against a real socket
 * and a real child process rather than an `inject`, which has neither.
 */

test("a handler that never returns becomes a 408 the caller can read", async () => {
  // 10 s is the shipped ceiling and is pinned by the knobs test below; a shorter
  // one here only keeps this test from taking ten seconds.
  const app = buildServer({ auth: "off", store: new Store(":memory:"), timeouts: { requestTimeout: 250 } });
  // The hanging route is test-only by construction: it is added to the built
  // instance, after `buildServer`, so no production path can reach it.
  app.get("/__hang", async () => new Promise(() => {}));
  await app.listen({ port: 0, host: "127.0.0.1" });
  try {
    const address = app.server.address();
    assert.ok(address !== null && typeof address === "object");
    // `fetch` treats the server's 408-then-close as a network error, so the
    // assertion is made on the response the socket actually carried.
    const { status, body } = await new Promise<{ status: number; body: string }>(
      (resolve, reject) => {
        const req = httpRequest(
          { host: "127.0.0.1", port: address.port, path: "/__hang", method: "GET" },
          (res) => {
            let text = "";
            res.setEncoding("utf8");
            res.on("data", (chunk: string) => (text += chunk));
            res.on("end", () => resolve({ status: res.statusCode ?? 0, body: text }));
          },
        );
        req.setTimeout(15_000, () => req.destroy(new Error("no 408 within 15 s")));
        req.on("error", reject);
        req.end();
      },
    );
    assert.equal(status, 408);
    assert.equal((JSON.parse(body) as { error: { code: string } }).error.code, "REQUEST_TIMEOUT");
  } finally {
    await app.close();
  }
});

test("the socket knobs are the documented ones", async () => {
  const app = buildServer({ auth: "off", store: new Store(":memory:") });
  try {
    await app.ready();
    assert.equal(app.server.requestTimeout, 10_000);
    assert.equal(app.initialConfig.connectionTimeout, 5_000);
    assert.equal(app.server.maxRequestsPerSocket, 1_000);
    assert.equal(app.initialConfig.requestIdHeader, "x-request-id");
  } finally {
    await app.close();
  }
});

test("SIGTERM lets the in-flight request finish, then refuses new ones", async () => {
  const child = spawn(
    process.execPath,
    ["--import", "tsx", "apps/server/test/fixtures/shutdown-child.ts"],
    {
      cwd: new URL("../../..", import.meta.url).pathname,
      env: { ...process.env, LATENT_LOG_LEVEL: "error" },
      stdio: ["ignore", "pipe", "pipe"],
    },
  );
  try {
    const port = await new Promise<number>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error("fixture did not start")), 20_000);
      let buffer = "";
      child.stdout.on("data", (chunk: Buffer) => {
        buffer += String(chunk);
        const match = /listening (\d+)/.exec(buffer);
        if (match !== null) {
          clearTimeout(timer);
          resolve(Number(match[1]));
        }
      });
      child.on("exit", (code) => {
        clearTimeout(timer);
        reject(new Error(`fixture exited before start with ${String(code)}`));
      });
    });

    // One request in flight when the signal lands. Its answer must arrive whole:
    // an immediate `process.exit(0)` truncates it, which is what makes this test
    // able to tell an orderly close from a fast one.
    const inFlight = new Promise<{ status: number; body: string }>((resolve, reject) => {
      const req = httpRequest(
        { host: "127.0.0.1", port, path: "/__slow", method: "GET" },
        (res) => {
          let text = "";
          res.setEncoding("utf8");
          res.on("data", (chunk: string) => (text += chunk));
          res.on("end", () => resolve({ status: res.statusCode ?? 0, body: text }));
          res.on("error", reject);
        },
      );
      req.on("error", reject);
      req.end();
    });
    await new Promise((resolve) => setTimeout(resolve, 100));
    child.kill("SIGTERM");

    const answer = await inFlight;
    assert.equal(answer.status, 200);
    assert.deepEqual(JSON.parse(answer.body), { ok: true, marks: ["one", "two", "three"] });

    const code = await new Promise<number | null>((resolve) => child.on("exit", resolve));
    assert.equal(code, 0);

    // After the process is gone, a new connection is refused rather than served.
    await assert.rejects(
      () =>
        new Promise((resolve, reject) => {
          const req = httpRequest({ host: "127.0.0.1", port, path: "/healthz" }, resolve);
          req.on("error", reject);
          req.end();
        }),
      (error: NodeJS.ErrnoException) => error.code === "ECONNREFUSED" || error.code === "ECONNRESET",
    );
  } finally {
    if (child.exitCode === null) child.kill("SIGKILL");
  }
});

test("a second signal during the close does not truncate the in-flight answer", async () => {
  // #169 B3, found on review: `process.once` detaches its listener *before* it
  // runs, so the second SIGTERM took the default action and killed the process
  // while the answer was still on the socket. The `closing` guard is only
  // reachable if the listener stays installed.
  const child = spawn(
    process.execPath,
    ["--import", "tsx", "apps/server/test/fixtures/shutdown-child.ts"],
    {
      cwd: new URL("../../..", import.meta.url).pathname,
      env: { ...process.env, LATENT_LOG_LEVEL: "error" },
      stdio: ["ignore", "pipe", "pipe"],
    },
  );
  try {
    const port = await new Promise<number>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error("fixture did not start")), 20_000);
      let buffer = "";
      child.stdout.on("data", (chunk: Buffer) => {
        buffer += String(chunk);
        const match = /listening (\d+)/.exec(buffer);
        if (match !== null) {
          clearTimeout(timer);
          resolve(Number(match[1]));
        }
      });
      child.on("exit", (code) => {
        clearTimeout(timer);
        reject(new Error(`fixture exited before start with ${String(code)}`));
      });
    });

    const inFlight = new Promise<{ status: number; body: string }>((resolve, reject) => {
      const req = httpRequest(
        { host: "127.0.0.1", port, path: "/__slow", method: "GET" },
        (res) => {
          let text = "";
          res.setEncoding("utf8");
          res.on("data", (chunk: string) => (text += chunk));
          res.on("end", () => resolve({ status: res.statusCode ?? 0, body: text }));
          res.on("error", reject);
        },
      );
      req.on("error", reject);
      req.end();
    });
    await new Promise((resolve) => setTimeout(resolve, 100));
    child.kill("SIGTERM");
    await new Promise((resolve) => setTimeout(resolve, 60));
    child.kill("SIGTERM");

    const answer = await inFlight;
    assert.equal(answer.status, 200);
    assert.deepEqual(JSON.parse(answer.body), { ok: true, marks: ["one", "two", "three"] });
    const code = await new Promise<number | null>((resolve) => child.on("exit", resolve));
    assert.equal(code, 0);
  } finally {
    if (child.exitCode === null) child.kill("SIGKILL");
  }
});
