import test from "node:test";
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { Store } from "@latent/store";
import { signJobCallback } from "@latent/adapters";
import { buildServer } from "../src/index.js";

/**
 * `#183` AC1/AC2: the callback route is the only place a runtime's word turns
 * into a finished job, so these cases are about what it refuses rather than what
 * it accepts. A route that only gets the happy path right is the route that
 * completes a job twice.
 */

const SECRET = "callback-secret-for-the-route-tests-0";
// The signer derives a job secret for this key id by default; the header has to
// name the same one, since the key id is inside the signed string.
const KID = "v1";
// The merge keeps #164's bearer boundary on, so these cases also prove the
// callback is reachable *because it carries its own signature*, not because the
// server was built with the gate disabled.
const TOKEN = randomBytes(32).toString("base64url");

function makeJob(store: Store) {
  const job = store.submitJob({ kind: "incubate", key: "idea-cb-1" });
  store.claimNextJob();
  return job;
}

function signedHeaders(input: {
  jobId: string;
  nonce: string;
  body: string;
  timestamp?: string;
  secret?: string;
}) {
  const timestamp = input.timestamp ?? new Date().toISOString();
  const signature = signJobCallback({
    secret: input.secret ?? SECRET,
    jobId: input.jobId,
    timestamp,
    nonce: input.nonce,
    body: input.body,
    keyId: KID,
  });
  return {
    "content-type": "application/json",
    "x-latent-signature": signature,
    "x-latent-kid": KID,
    "x-latent-nonce": input.nonce,
    "x-latent-timestamp": timestamp,
  };
}

const CALLBACK_ENV_KEYS = [
  "LATENT_CALLBACK_SECRET",
  "LATENT_CALLBACK_SECRET_PREVIOUS",
  "LATENT_CALLBACK_PREVIOUS_KID",
] as const;

function withCallbackEnv<T>(
  env: Partial<Record<(typeof CALLBACK_ENV_KEYS)[number], string>>,
  run: () => T,
): T {
  const saved = CALLBACK_ENV_KEYS.map((key) => [key, process.env[key]] as const);
  for (const key of CALLBACK_ENV_KEYS) delete process.env[key];
  for (const key of CALLBACK_ENV_KEYS) {
    const value = env[key];
    if (value !== undefined) process.env[key] = value;
  }
  try {
    return run();
  } finally {
    for (const [key, value] of saved) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
}

test("a signed callback finishes the job exactly once", async () => {
  const store = new Store(":memory:");
  const app = buildServer({ auth: { token: TOKEN }, store, callbackSecret: SECRET });
  try {
    const job = makeJob(store);
    const body = JSON.stringify({ job_id: job.id, status: "done" });

    // The bearer gate is on (the merge kept #164); an ordinary `/v1` route
    // refuses this caller, so the callback's 200 below is the signature working.
    const gated = await app.inject({ method: "GET", url: "/v1/fragments" });
    assert.equal(gated.statusCode, 401, gated.body);

    const first = await app.inject({
      method: "POST",
      url: "/v1/jobs/callback",
      headers: signedHeaders({ jobId: job.id, nonce: "nonce-1", body }),
      payload: body,
    });
    assert.equal(first.statusCode, 200, first.body);
    assert.equal(store.getJob(job.id)?.status, "done");

    // Same signature, same nonce: the durable record is what refuses it, not a
    // per-process Set that a restart would forget.
    const replay = await app.inject({
      method: "POST",
      url: "/v1/jobs/callback",
      headers: signedHeaders({ jobId: job.id, nonce: "nonce-1", body }),
      payload: body,
    });
    assert.equal(replay.statusCode, 409, replay.body);
    assert.equal(store.getJob(job.id)?.status, "done");
    const completed = store
      .listEvents("local", `job:${job.id}`)
      .filter((e) => e.type === "job.completed");
    assert.equal(completed.length, 1);
  } finally {
    await app.close();
    store.close();
  }
});

test("a callback with a bad signature is refused and changes nothing", async () => {
  const store = new Store(":memory:");
  const app = buildServer({ auth: { token: TOKEN }, store, callbackSecret: SECRET });
  try {
    const job = makeJob(store);
    const body = JSON.stringify({ job_id: job.id, status: "done" });
    const headers = signedHeaders({ jobId: job.id, nonce: "nonce-2", body });
    headers["x-latent-signature"] = "0".repeat(64);

    const res = await app.inject({ method: "POST", url: "/v1/jobs/callback", headers, payload: body });
    assert.equal(res.statusCode, 401, res.body);
    assert.equal(store.getJob(job.id)?.status, "running");
  } finally {
    await app.close();
    store.close();
  }
});

test("a callback for another job's signature is refused", async () => {
  const store = new Store(":memory:");
  const app = buildServer({ auth: { token: TOKEN }, store, callbackSecret: SECRET });
  try {
    const job = makeJob(store);
    const other = store.submitJob({ kind: "incubate", key: "idea-cb-2" });
    const body = JSON.stringify({ job_id: other.id, status: "done" });
    // Signed for `job`, sent for `other`: the job id is inside the signed string,
    // so this must not verify for the second job.
    const headers = signedHeaders({ jobId: job.id, nonce: "nonce-3", body });

    const res = await app.inject({ method: "POST", url: "/v1/jobs/callback", headers, payload: body });
    assert.equal(res.statusCode, 401, res.body);
    assert.equal(store.getJob(other.id)?.status, "queued");
  } finally {
    await app.close();
    store.close();
  }
});

test("the route refuses to run without a secret instead of accepting anything", async () => {
  const store = new Store(":memory:");
  const app = buildServer({ auth: { token: TOKEN }, store });
  try {
    const job = makeJob(store);
    const body = JSON.stringify({ job_id: job.id, status: "done" });
    const res = await app.inject({
      method: "POST",
      url: "/v1/jobs/callback",
      headers: signedHeaders({ jobId: job.id, nonce: "nonce-4", body }),
      payload: body,
    });
    assert.equal(res.statusCode, 503, res.body);
    assert.equal(store.getJob(job.id)?.status, "running");
  } finally {
    await app.close();
    store.close();
  }
});

test("a refused transition does not spend the nonce", async () => {
  const store = new Store(":memory:");
  const app = buildServer({ auth: { token: TOKEN }, store, callbackSecret: SECRET });
  try {
    // Queued, not running: the transition will refuse. If the nonce were spent
    // first, the retry a runtime makes after a 409 would be told it replayed.
    const job = store.submitJob({ kind: "incubate", key: "idea-cb-5" });
    const body = JSON.stringify({ job_id: job.id, status: "done" });
    const headers = signedHeaders({ jobId: job.id, nonce: "nonce-5", body });

    const early = await app.inject({ method: "POST", url: "/v1/jobs/callback", headers, payload: body });
    assert.equal(early.statusCode, 409, early.body);
    assert.match(early.body, /CALLBACK_JOB_NOT_RUNNING/);

    store.claimNextJob();
    const retry = await app.inject({ method: "POST", url: "/v1/jobs/callback", headers, payload: body });
    assert.equal(retry.statusCode, 200, retry.body);
    assert.equal(store.getJob(job.id)?.status, "done");
  } finally {
    await app.close();
    store.close();
  }
});

test("a key id this server does not know is refused", async () => {
  const store = new Store(":memory:");
  const app = buildServer({ auth: { token: TOKEN }, store, callbackSecret: SECRET });
  try {
    const job = makeJob(store);
    const body = JSON.stringify({ job_id: job.id, status: "done" });
    const headers = signedHeaders({ jobId: job.id, nonce: "nonce-6", body });
    // Signed with the same root but a different key id: the secret derives per
    // key id, so without a closed set this verifies as a "rotation".
    headers["x-latent-kid"] = "v9";
    const res = await app.inject({ method: "POST", url: "/v1/jobs/callback", headers, payload: body });
    assert.equal(res.statusCode, 401, res.body);
    assert.match(res.body, /CALLBACK_KID_UNKNOWN/);
    assert.equal(store.getJob(job.id)?.status, "running");
  } finally {
    await app.close();
    store.close();
  }
});

test("a client that floods the route is refused and the window reopens", async () => {
  const store = new Store(":memory:");
  const app = buildServer({
    auth: { token: TOKEN },
    store,
    callbackSecret: SECRET,
    // A short window so the test can wait it out: the plugin owns the clock, and
    // faking it would test my clock rather than the limiter that ships.
    callbackRateLimit: { max: 2, windowMs: 400 },
  });
  try {
    const job = makeJob(store);
    const body = JSON.stringify({ job_id: job.id, status: "done" });
    const bad = (nonce: string) => ({
      ...signedHeaders({ jobId: job.id, nonce, body }),
      // The wrong secret: refused, but only after the budget check, which is the
      // point -- a flood must not buy HMAC work.
      "x-latent-signature": "00".repeat(32),
    });

    assert.equal((await app.inject({ method: "POST", url: "/v1/jobs/callback", headers: bad("n-1"), payload: body })).statusCode, 401);
    assert.equal((await app.inject({ method: "POST", url: "/v1/jobs/callback", headers: bad("n-2"), payload: body })).statusCode, 401);
    const blocked = await app.inject({ method: "POST", url: "/v1/jobs/callback", headers: bad("n-3"), payload: body });
    assert.equal(blocked.statusCode, 429, blocked.body);
    assert.match(blocked.body, /CALLBACK_RATE_LIMITED/);
    assert.ok(blocked.headers["retry-after"], "a 429 must say when to come back");

    await new Promise((resolve) => setTimeout(resolve, 450));
    const ok = await app.inject({
      method: "POST",
      url: "/v1/jobs/callback",
      headers: signedHeaders({ jobId: job.id, nonce: "n-4", body }),
      payload: body,
    });
    assert.equal(ok.statusCode, 200, ok.body);
    assert.equal(store.getJob(job.id)?.status, "done");
  } finally {
    await app.close();
    store.close();
  }
});

test("#781 rotation accepts both old and new root keys by kid", async () => {
  const store = new Store(":memory:");
  const PREVIOUS = "previous-callback-secret-for-rotation-tests";
  const previousKid = "v0";
  const app = buildServer({
    auth: { token: TOKEN },
    store,
    callbackSecret: SECRET,
    callbackKeyIds: ["v1"],
    callbackPreviousSecret: PREVIOUS,
    callbackPreviousKeyId: previousKid,
  });
  try {
    const oldJob = makeJob(store);
    const oldBody = JSON.stringify({ job_id: oldJob.id, status: "done" });
    const oldTs = new Date().toISOString();
    const oldSig = signJobCallback({
      secret: PREVIOUS,
      jobId: oldJob.id,
      timestamp: oldTs,
      nonce: "rot-old-1",
      body: oldBody,
      keyId: previousKid,
    });
    const oldRes = await app.inject({
      method: "POST",
      url: "/v1/jobs/callback",
      headers: {
        "content-type": "application/json",
        "x-latent-signature": oldSig,
        "x-latent-kid": previousKid,
        "x-latent-nonce": "rot-old-1",
        "x-latent-timestamp": oldTs,
      },
      payload: oldBody,
    });
    assert.equal(oldRes.statusCode, 200, oldRes.body);
    assert.equal(store.getJob(oldJob.id)?.status, "done");

    const newJob = makeJob(store);
    const newBody = JSON.stringify({ job_id: newJob.id, status: "done" });
    const newRes = await app.inject({
      method: "POST",
      url: "/v1/jobs/callback",
      headers: signedHeaders({ jobId: newJob.id, nonce: "rot-new-1", body: newBody }),
      payload: newBody,
    });
    assert.equal(newRes.statusCode, 200, newRes.body);
    assert.equal(store.getJob(newJob.id)?.status, "done");
  } finally {
    await app.close();
    store.close();
  }
});

test("#781 a nonce spent under one kid replays under the other kid", async () => {
  const store = new Store(":memory:");
  const PREVIOUS = "previous-callback-secret-for-rotation-tests";
  const app = buildServer({
    auth: { token: TOKEN },
    store,
    callbackSecret: SECRET,
    callbackKeyIds: ["v1"],
    callbackPreviousSecret: PREVIOUS,
    callbackPreviousKeyId: "v0",
  });
  try {
    const first = makeJob(store);
    const firstBody = JSON.stringify({ job_id: first.id, status: "done" });
    const ok = await app.inject({
      method: "POST",
      url: "/v1/jobs/callback",
      headers: signedHeaders({ jobId: first.id, nonce: "shared-nonce", body: firstBody }),
      payload: firstBody,
    });
    assert.equal(ok.statusCode, 200, ok.body);

    const second = makeJob(store);
    const secondBody = JSON.stringify({ job_id: second.id, status: "done" });
    const ts = new Date().toISOString();
    const sig = signJobCallback({
      secret: PREVIOUS,
      jobId: second.id,
      timestamp: ts,
      nonce: "shared-nonce",
      body: secondBody,
      keyId: "v0",
    });
    const replay = await app.inject({
      method: "POST",
      url: "/v1/jobs/callback",
      headers: {
        "content-type": "application/json",
        "x-latent-signature": sig,
        "x-latent-kid": "v0",
        "x-latent-nonce": "shared-nonce",
        "x-latent-timestamp": ts,
      },
      payload: secondBody,
    });
    assert.equal(replay.statusCode, 409, replay.body);
    assert.equal(store.getJob(second.id)?.status, "running");
  } finally {
    await app.close();
    store.close();
  }
});

test("#781 empty previous secret is ignored and invalid config is refused", async () => {
  const store = new Store(":memory:");
  const app = buildServer({
    auth: { token: TOKEN },
    store,
    callbackSecret: SECRET,
    callbackPreviousSecret: "",
    callbackPreviousKeyId: "v0",
  });
  try {
    const job = makeJob(store);
    const body = JSON.stringify({ job_id: job.id, status: "done" });
    const ts = new Date().toISOString();
    const headers = signedHeaders({ jobId: job.id, nonce: "empty-prev", body });
    headers["x-latent-kid"] = "v0";
    headers["x-latent-timestamp"] = ts;
    const res = await app.inject({ method: "POST", url: "/v1/jobs/callback", headers, payload: body });
    assert.equal(res.statusCode, 401, res.body);
    assert.match(res.body, /CALLBACK_KID_UNKNOWN/);
    assert.equal(store.getJob(job.id)?.status, "running");
  } finally {
    await app.close();
    store.close();
  }
  assert.throws(
    () =>
      buildServer({
        auth: { token: TOKEN },
        store: new Store(":memory:"),
        callbackSecret: SECRET,
        callbackKeyIds: ["v1", "v1"],
      }),
    /duplicate callback key id/,
  );
  assert.throws(
    () =>
      buildServer({
        auth: { token: TOKEN },
        store: new Store(":memory:"),
        callbackSecret: SECRET,
        callbackPreviousSecret: "too-short",
      }),
    /at least 16 characters/,
  );
});

test("#790 boot refuses blank callback key ids and a previous-only root", async () => {
  const store = new Store(":memory:");
  const PREVIOUS = "previous-callback-secret-for-rotation-tests";
  const base = { auth: { token: TOKEN }, store };
  try {
    withCallbackEnv({}, () => {
      assert.throws(
        () => buildServer({ ...base, callbackSecret: SECRET, callbackKeyIds: ["v1", ""] }),
        /callbackKeyIds/,
      );
      assert.throws(
        () => buildServer({ ...base, callbackSecret: SECRET, callbackKeyIds: ["v1", "   "] }),
        /callbackKeyIds/,
      );
      assert.throws(
        () =>
          buildServer({
            ...base,
            callbackSecret: SECRET,
            callbackPreviousSecret: PREVIOUS,
            callbackPreviousKeyId: "",
          }),
        /callbackPreviousKeyId/,
      );
      assert.throws(
        () =>
          buildServer({
            ...base,
            callbackSecret: SECRET,
            callbackPreviousSecret: PREVIOUS,
            callbackPreviousKeyId: " \t ",
          }),
        /callbackPreviousKeyId/,
      );
      assert.throws(
        () => buildServer({ ...base, callbackPreviousSecret: PREVIOUS }),
        /callbackPreviousSecret.*callbackSecret/,
      );
    });
    withCallbackEnv({ LATENT_CALLBACK_SECRET_PREVIOUS: PREVIOUS }, () => {
      assert.throws(
        () => buildServer(base),
        /LATENT_CALLBACK_SECRET_PREVIOUS.*LATENT_CALLBACK_SECRET/,
      );
    });
    withCallbackEnv(
      { LATENT_CALLBACK_SECRET_PREVIOUS: PREVIOUS, LATENT_CALLBACK_PREVIOUS_KID: " " },
      () => {
        assert.throws(
          () => buildServer({ ...base, callbackSecret: SECRET }),
          /callbackPreviousKeyId/,
        );
      },
    );

    // The existing #781 rotation test verifies v1/v0 routing; this control proves
    // the valid pair still boots after the new validation.
    const control = withCallbackEnv({}, () =>
      buildServer({
        ...base,
        callbackSecret: SECRET,
        callbackKeyIds: ["v1"],
        callbackPreviousSecret: PREVIOUS,
        callbackPreviousKeyId: "v0",
      }),
    );
    await control.ready();
    await control.close();
  } finally {
    store.close();
  }
});
