import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  ModelReconstructor,
  ModelReplayError,
  reconstructorFromEnv,
  createReplayFetch,
  modelRequestKey,
  writeModelReplayFixture,
} from "../src/index.js";
import type { FetchLike } from "../src/index.js";
import type { Fragment } from "@latent/core";

const fragment: Fragment = {
  id: "frg_ident0001",
  captured_at: "2026-12-02T00:00:00Z",
  kind: "text",
  content: "soil biosensor for heavy metals",
  privacy: "private",
};

const valid = {
  title: "soil biosensor",
  one_liner: "A soil biosensor for heavy metals.",
  hypotheses: [
    {
      variant: "conservative",
      statement: "Use a characterised whole-cell reporter.",
      confidence: 0.42,
      confidence_basis: "C",
    },
    {
      variant: "ambitious",
      statement: "Change the host and the readout.",
      confidence: 0.28,
      confidence_basis: "C",
    },
    {
      variant: "cross_domain",
      statement: "Borrow an electrochemical readout.",
      confidence: 0.22,
      confidence_basis: "C",
    },
  ],
  assumptions: [
    { statement: "The readout can be quantitative.", risk: "high" },
  ],
  claims: [
    {
      text: "The host is not yet confirmed.",
      status: "unknown",
      confidence: 0.2,
      confidence_basis: "C",
    },
  ],
  open_questions: [
    {
      question: "What is the one measurable number?",
      expected_information_gain: 0.7,
      variable: "success.metric",
    },
  ],
};

function ok() {
  return {
    ok: true,
    status: 200,
    text: async () => JSON.stringify(valid),
    json: async () => ({ choices: [{ message: { content: JSON.stringify(valid) } }] }),
  };
}

/** Runs one call and returns the request body that reached `fetch`. */
async function captureBody(
  options: Record<string, unknown> = {},
): Promise<{ body: string; seed: number; identity: unknown }> {
  const bodies: string[] = [];
  const model = new ModelReconstructor({
    baseUrl: "https://api.example.test/v1/",
    apiKey: "test-key",
    model: "test-model",
    fetchImpl: (async (_url: string, init: { body: string }) => {
      bodies.push(init.body);
      return ok();
    }) as FetchLike,
    allowPrivate: true,
    ...options,
  });
  await model.reconstruct({ fragment, verticalId: "igem" });
  return {
    body: bodies[0] as string,
    seed: model.seed,
    identity: model.identity,
  };
}

test("a pinned seed is sent with every request", async () => {
  const { body, seed, identity } = await captureBody({ seed: 7 });
  assert.equal(seed, 7);
  assert.equal((JSON.parse(body) as { seed?: number }).seed, 7);
  assert.deepEqual(identity, {
    name: "openai-compatible",
    base_url_host: "api.example.test",
    model: "test-model",
    temperature: 0,
    seed: 7,
  });
});

test("the same seed produces the same request body", async () => {
  const a = await captureBody({ seed: 424242 });
  const b = await captureBody({ seed: 424242 });
  assert.equal(a.body, b.body);
});

test("a different seed produces a different request body", async () => {
  const a = await captureBody({ seed: 1 });
  const b = await captureBody({ seed: 2 });
  assert.notEqual(a.body, b.body);
  assert.equal((JSON.parse(a.body) as { seed: number }).seed, 1);
  assert.equal((JSON.parse(b.body) as { seed: number }).seed, 2);
});

const modelEnv = {
  LATENT_RECONSTRUCTOR: "model",
  LATENT_MODEL_BASE_URL: "https://api.example.test/v1/",
  LATENT_MODEL_API_KEY: "test-key",
  LATENT_MODEL_NAME: "test-model",
} as const;

test("LATENT_MODEL_SEED pins the seed through reconstructorFromEnv", () => {
  const model = reconstructorFromEnv({
    ...modelEnv,
    LATENT_MODEL_SEED: "1234",
  }) as ModelReconstructor;
  assert.equal(model.seed, 1234);
});

test("the constructor does not read the ambient seed", () => {
  // One parser, one place: a caller that builds the adapter directly must not
  // pick up a process-wide variable it never passed (#335 review).
  const previous = process.env.LATENT_MODEL_SEED;
  process.env.LATENT_MODEL_SEED = "1234";
  try {
    const model = new ModelReconstructor({
      baseUrl: "https://api.example.test/v1/",
      apiKey: "test-key",
      model: "test-model",
      allowPrivate: true,
    });
    assert.notEqual(model.seed, 1234, "the ambient variable is not a constructor input");
  } finally {
    if (previous === undefined) delete process.env.LATENT_MODEL_SEED;
    else process.env.LATENT_MODEL_SEED = previous;
  }
});

test("an explicit env object without a seed does not pick up the ambient one", () => {
  const previous = process.env.LATENT_MODEL_SEED;
  process.env.LATENT_MODEL_SEED = "1234";
  try {
    const model = reconstructorFromEnv({ ...modelEnv }) as ModelReconstructor;
    assert.notEqual(model.seed, 1234, "the env argument wins over process.env");
  } finally {
    if (previous === undefined) delete process.env.LATENT_MODEL_SEED;
    else process.env.LATENT_MODEL_SEED = previous;
  }
});

test("a non-numeric LATENT_MODEL_SEED is refused by the one parser", () => {
  assert.throws(
    () => reconstructorFromEnv({ ...modelEnv, LATENT_MODEL_SEED: "abc" }),
    /LATENT_MODEL_SEED must be a non-negative integer, got "abc"/,
  );
});

test("an unpinned seed is still a real integer that is recorded", async () => {
  delete process.env.LATENT_MODEL_SEED;
  const first = await captureBody();
  const second = await captureBody();
  assert.ok(Number.isInteger(first.seed) && first.seed > 0);
  assert.ok(Number.isInteger(second.seed) && second.seed > 0);
  assert.notEqual(first.seed, second.seed, "an unseeded adapter draws per instance");
});

test("a negative or non-integer seed is refused at construction", () => {
  assert.throws(
    () =>
      new ModelReconstructor({
        baseUrl: "https://api.example.test/v1/",
        apiKey: "test-key",
        model: "test-model",
        seed: -1,
      }),
    /seed must be a non-negative safe integer/,
  );
  assert.throws(
    () =>
      new ModelReconstructor({
        baseUrl: "https://api.example.test/v1/",
        apiKey: "test-key",
        model: "test-model",
        seed: 1.5,
      }),
    /seed must be a non-negative safe integer/,
  );
});

test("a fixture records the provider identity as a host, never a URL or key", () => {
  const dir = mkdtempSync(join(tmpdir(), "latent-identity-"));
  try {
    const body = JSON.stringify({
      model: "test-model",
      temperature: 0,
      seed: 99,
      messages: [{ role: "user", content: "public text" }],
    });
    const path = writeModelReplayFixture({
      dir,
      requestBody: body,
      response: { choices: [{ message: { content: "x" } }] },
      privacy: "public",
      baseUrl: "https://api.example.test/v1/chat/completions?api_key=sk-secret123",
      providerName: "openai-compatible",
    });
    const raw = readFileSync(path, "utf8");
    const fixture = JSON.parse(raw) as {
      provider?: {
        name: string;
        base_url_host: string;
        model: string;
        temperature: number;
        seed: number | null;
      };
    };
    assert.deepEqual(fixture.provider, {
      name: "openai-compatible",
      base_url_host: "api.example.test",
      model: "test-model",
      temperature: 0,
      seed: 99,
    });
    assert.ok(!raw.includes("sk-"), "a fixture must never carry a key-shaped string");
    assert.ok(!raw.includes("/v1/chat/completions"), "the full URL is not recorded");
    assert.ok(!raw.includes("api_key"), "the query string is not recorded");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a replay under a different seed is MODEL_REPLAY_MISMATCH, not a stale answer", async () => {
  const dir = mkdtempSync(join(tmpdir(), "latent-mismatch-"));
  try {
    const recorded = JSON.stringify({
      model: "test-model",
      temperature: 0,
      seed: 7,
      messages: [{ role: "user", content: "public text" }],
    });
    writeModelReplayFixture({
      dir,
      requestBody: recorded,
      response: { choices: [{ message: { content: JSON.stringify(valid) } }] },
      privacy: "public",
      baseUrl: "https://api.example.test/v1/",
    });
    const replay = createReplayFetch({ dir });
    const other = JSON.stringify({
      model: "test-model",
      temperature: 0,
      seed: 8,
      messages: [{ role: "user", content: "public text" }],
    });
    // The key does not include the seed on purpose: existing fixtures keep
    // resolving, and the identity check is what refuses the wrong run.
    assert.equal(modelRequestKey(other), modelRequestKey(recorded));
    await assert.rejects(
      () =>
        replay("https://api.example.test/v1/chat/completions", {
          body: other,
          headers: {},
          method: "POST",
          signal: new AbortController().signal,
        } as never),
      (error: unknown) =>
        error instanceof ModelReplayError &&
        error.code === "MODEL_REPLAY_MISMATCH" &&
        /provider\.seed/.test(error.message),
    );
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a pre-#180 fixture without an identity block still replays", async () => {
  const dir = mkdtempSync(join(tmpdir(), "latent-legacy-"));
  try {
    const body = JSON.stringify({
      model: "test-model",
      temperature: 0,
      messages: [{ role: "user", content: "public text" }],
    });
    const path = join(dir, `${modelRequestKey(body)}.json`);
    writeFileSync(
      path,
      JSON.stringify({
        model: "test-model",
        temperature: 0,
        redacted: true,
        response: { choices: [{ message: { content: JSON.stringify(valid) } }] },
      }),
      "utf8",
    );
    const replay = createReplayFetch({ dir });
    const response = await replay(
      "https://api.example.test/v1/chat/completions",
      { body, headers: {}, method: "POST", signal: new AbortController().signal } as never,
    );
    assert.equal(response.ok, true);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a fixture recorded for another model names the field", async () => {
  const dir = mkdtempSync(join(tmpdir(), "latent-model-mismatch-"));
  try {
    const recorded = JSON.stringify({
      model: "test-model",
      temperature: 0,
      messages: [{ role: "user", content: "public text" }],
    });
    writeModelReplayFixture({
      dir,
      requestBody: recorded,
      response: { choices: [{ message: { content: JSON.stringify(valid) } }] },
      privacy: "public",
      baseUrl: "https://api.example.test/v1/",
    });
    const replay = createReplayFetch({ dir });
    const other = JSON.stringify({
      model: "other-model",
      temperature: 0,
      messages: [{ role: "user", content: "public text" }],
    });
    assert.notEqual(modelRequestKey(other), modelRequestKey(recorded));
    // A different model resolves to a different key and is a missing fixture,
    // not a mismatch: the mismatch is reserved for the same key, other identity.
    await assert.rejects(
      () =>
        replay("https://api.example.test/v1/chat/completions", {
          body: other,
          headers: {},
          method: "POST",
          signal: new AbortController().signal,
        } as never),
      (error: unknown) =>
        error instanceof ModelReplayError &&
        error.code === "REPLAY_FIXTURE_MISSING",
    );
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
