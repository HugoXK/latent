/**
 * The runtime port, end to end, against a local fake.
 *
 * Named "local-runtime" on purpose: `AGENTS.md` rule 0 scopes a Latent approval to
 * Latent and forbids wiring it to FlyBot beyond the documented port. Nothing here
 * talks to FlyBot — the counterpart is a `node:http` server on port 0 in this file —
 * and the name should not suggest otherwise.
 */
import test from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { randomBytes } from "node:crypto";
import type { AddressInfo } from "node:net";
import { Store } from "@latent/store";
import { HttpAgentRuntime, signJobCallback } from "@latent/adapters";
import { buildServer } from "../src/index.js";

/**
 * `#202` AC1/AC2: the callback route is tested route-by-route in
 * `job-callback.test.ts`; this file is the one place the *contract* is exercised
 * end to end -- a real socket, a runtime that speaks the documented dialect and
 * answers by calling back, and a job that ends `done` because of what came back
 * over the wire rather than because a test called a method.
 *
 * A real FlyBot run is not a criterion (AC4): it is an external system, it cannot
 * run in CI, and a green test that needed a network would be a flake with a nice
 * name. The fake runtime is the criterion; the real run belongs in `Not run:`.
 */

const SECRET = "callback-secret-for-the-local-runtime-e2e-0";
const KID = "v1";
// The runtime's outbound token is unrelated to the API bearer gate; the e2e
// server keeps #164's gate on and answers the callback through its HMAC.
const TOKEN = "runtime-token-for-the-e2e-0";
const API_TOKEN = randomBytes(32).toString("base64url");

type SeenJob = { id: string; kind: string; callbackUrl: string };

/** The runtime side of the contract: take a job, answer, then call back. */
async function startFakeRuntime(input: {
  onJob: (job: SeenJob) => void;
  status: number;
}): Promise<{ baseUrl: string; close: () => Promise<void> }> {
  const server = http.createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on("data", (chunk: Buffer) => chunks.push(chunk));
    req.on("end", () => {
      const raw = Buffer.concat(chunks).toString("utf8");
      const parsed = JSON.parse(raw) as {
        id: string;
        kind: string;
        payload: { callback?: { url?: string } };
      };
      const callbackUrl = parsed.payload.callback?.url ?? "";
      res.writeHead(input.status, { "content-type": "application/json" });
      res.end(JSON.stringify(input.status >= 400 ? { error: "upstream" } : { ref: "fly_ref_1" }));
      // Always reported: the 5xx case has to prove the runtime saw the job, or
      // the test would pass on a runtime that never received one.
      input.onJob({ id: parsed.id, kind: parsed.kind, callbackUrl });
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as AddressInfo;
  return {
    baseUrl: `http://127.0.0.1:${port}`,
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  };
}

async function waitFor<T>(check: () => T | undefined, what: string): Promise<T> {
  for (let i = 0; i < 200; i += 1) {
    const value = check();
    if (value !== undefined) return value;
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  throw new Error(`timed out waiting for ${what}`);
}

test("a job submitted through the runtime ends done through the callback", async () => {
  const store = new Store(":memory:");
  const app = buildServer({ auth: { token: API_TOKEN }, store, callbackSecret: SECRET });
  await app.listen({ port: 0, host: "127.0.0.1" });
  const { port } = app.server.address() as AddressInfo;
  const callbackUrl = `http://127.0.0.1:${port}/v1/jobs/callback`;

  const callbacks: Array<{ status: number; body: string }> = [];
  const runtime = await startFakeRuntime({
    status: 200,
    onJob: (job) => {
      // What a real runtime does after it has the job: sign with the shared
      // secret and post the result to the URL in the descriptor.
      const body = JSON.stringify({ job_id: job.id, status: "done", ref: "fly_ref_1" });
      const timestamp = new Date().toISOString();
      const nonce = `nonce-${job.id}`;
      const signature = signJobCallback({
        secret: SECRET,
        jobId: job.id,
        timestamp,
        nonce,
        body,
        keyId: KID,
      });
      void fetch(job.callbackUrl, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-latent-signature": signature,
          "x-latent-kid": KID,
          "x-latent-nonce": nonce,
          "x-latent-timestamp": timestamp,
        },
        body,
      }).then(async (res) => {
        callbacks.push({ status: res.status, body: await res.text() });
        // AC2: the same nonce again, from the same runtime, must not finish a
        // second time.
        const replay = await fetch(job.callbackUrl, {
          method: "POST",
          headers: {
            "content-type": "application/json",
            "x-latent-signature": signature,
            "x-latent-kid": KID,
            "x-latent-nonce": nonce,
            "x-latent-timestamp": timestamp,
          },
          body,
        });
        callbacks.push({ status: replay.status, body: await replay.text() });
      });
    },
  });

  try {
    const job = store.submitJob({ kind: "incubate", key: "idea-e2e-1" });
    store.claimNextJob();
    const client = new HttpAgentRuntime({
      baseUrl: runtime.baseUrl,
      token: TOKEN,
      callbackUrl,
      allowInsecureHttp: true,
    });
    const { ref } = await client.schedule({
      id: job.id,
      kind: "incubate",
      payload: { seed: { type: "idea", id: "idea-e2e-1" }, budget: 2 },
    });
    assert.equal(ref, "fly_ref_1");

    const done = await waitFor(
      () => (store.getJob(job.id)?.status === "done" ? store.getJob(job.id) : undefined),
      "the job to be finished by the callback",
    );
    assert.equal(done?.id, job.id);

    // The events are the record a reader trusts, so they are asserted by name
    // rather than by count: `job.queued` from submit, `job.started` from the
    // claim, `job.completed` from the callback.
    const types = store.listEvents("local", `job:${job.id}`).map((event) => event.type);
    assert.deepEqual(types, ["job.queued", "job.started", "job.completed"]);

    // The replay is a second round trip, so waiting for the job to be `done` is
    // not the same as waiting for it: under a loaded suite the test raced its own
    // runtime and read `undefined`.
    const [first, replay] = await waitFor(
      () => (callbacks.length === 2 ? callbacks : undefined),
      "both the callback and its replay",
    );
    assert.equal(first?.status, 200, first?.body);
    assert.equal(replay?.status, 409, replay?.body);
    assert.equal(
      store.listEvents("local", `job:${job.id}`).filter((event) => event.type === "job.completed").length,
      1,
    );
  } finally {
    await runtime.close();
    await app.close();
    store.close();
  }
});

test("a runtime that answers 5xx leaves the job unstarted, not finished", async () => {
  const store = new Store(":memory:");
  const app = buildServer({ auth: { token: API_TOKEN }, store, callbackSecret: SECRET });
  await app.listen({ port: 0, host: "127.0.0.1" });
  const { port } = app.server.address() as AddressInfo;

  let sawJob = false;
  const runtime = await startFakeRuntime({
    status: 500,
    onJob: () => {
      sawJob = true;
    },
  });

  try {
    const job = store.submitJob({ kind: "incubate", key: "idea-e2e-2" });
    store.claimNextJob();
    const client = new HttpAgentRuntime({
      baseUrl: runtime.baseUrl,
      token: TOKEN,
      callbackUrl: `http://127.0.0.1:${port}/v1/jobs/callback`,
      allowInsecureHttp: true,
    });

    await assert.rejects(
      () =>
        client.schedule({
          id: job.id,
          kind: "incubate",
          payload: { seed: { type: "idea", id: "idea-e2e-2" } },
        }),
      (error: { code?: string; status?: number }) =>
        error.code === "RUNTIME_HTTP_ERROR" && error.status === 500,
    );
    assert.equal(sawJob, true);

    // The failure belongs to the caller's retry path (#197), so this test asserts
    // the state it must not reach: a 5xx from the runtime is never a `done` job.
    assert.equal(store.getJob(job.id)?.status, "running");
    assert.deepEqual(
      store.listEvents("local", `job:${job.id}`).map((event) => event.type),
      ["job.queued", "job.started"],
    );
  } finally {
    await runtime.close();
    await app.close();
    store.close();
  }
});
