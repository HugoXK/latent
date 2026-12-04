import test from "node:test";
import assert from "node:assert/strict";
import {
  EmbeddingError,
  HashingEmbeddingProvider,
  HttpEmbeddingProvider,
  cosine,
} from "../src/index.js";
import type { EmbeddingFetch } from "../src/index.js";

test("hashing embeddings are deterministic and normalized", async () => {
  const provider = new HashingEmbeddingProvider(16);
  const [left, right] = await provider.embed([
    "arsenic biosensor",
    "arsenic biosensor",
  ]);
  assert.ok(left && right);
  assert.deepEqual(left, right);
  assert.ok(Math.abs(cosine(left, left) - 1) < 1e-9);
});

test("cosine handles an orthogonal pair", () => {
  assert.equal(cosine([1, 0], [0, 1]), 0);
});

test("the HTTP provider parses an OpenAI-compatible response", async () => {
  const fetchImpl: EmbeddingFetch = async () => ({
    ok: true,
    status: 200,
    text: async () => "",
    json: async () => ({
      data: [{ embedding: [1, 0, 0] }, { embedding: [0, 1, 0] }],
    }),
  });
  const provider = new HttpEmbeddingProvider({
    baseUrl: "https://example.test/v1",
    apiKey: "k",
    model: "m",
    fetchImpl,
  });
  assert.deepEqual(await provider.embed(["a", "b"]), [
    [1, 0, 0],
    [0, 1, 0],
  ]);
});

test("the HTTP provider fails on the wrong number of vectors", async () => {
  const fetchImpl: EmbeddingFetch = async () => ({
    ok: true,
    status: 200,
    text: async () => "",
    json: async () => ({ data: [] }),
  });
  const provider = new HttpEmbeddingProvider({
    baseUrl: "https://example.test/v1",
    apiKey: "k",
    model: "m",
    fetchImpl,
  });
  await assert.rejects(() => provider.embed(["a"]), /wrong number/);
});

test("the HTTP provider surfaces an HTTP error", async () => {
  const fetchImpl: EmbeddingFetch = async () => ({
    ok: false,
    status: 500,
    text: async () => "boom",
    json: async () => null,
  });
  const provider = new HttpEmbeddingProvider({
    baseUrl: "https://example.test/v1",
    apiKey: "k",
    model: "m",
    fetchImpl,
  });
  await assert.rejects(() => provider.embed(["a"]), /HTTP 500/);
});

// ---------------------------------------------------------------------------
// #175: the HTTP provider must be bounded, retryable and assertable.
//
// Every test below injects `fetchImpl`; nothing reaches the network. A fake
// clock is passed in as `now`/`sleep` so the backoff sequence is asserted
// without waiting for it.
// ---------------------------------------------------------------------------

/** A response object with the shape `EmbeddingFetch` promises. */
function reply(status: number, body: unknown, headers: Record<string, string> = {}) {
  return {
    ok: status >= 200 && status < 300,
    status,
    text: async () => JSON.stringify(body),
    json: async () => body,
    headers: { get: (name: string) => headers[name.toLowerCase()] ?? null },
  };
}

const vectors = (n: number, dim = 3) =>
  ({ data: Array.from({ length: n }, (_, i) => ({ embedding: Array.from({ length: dim }, (_, d) => (d === i % dim ? 1 : 0)) })) });

test("embeds in batches of maxBatch", async () => {
  const sizes: number[] = [];
  const fetchImpl: EmbeddingFetch = async (_url, init) => {
    const body = JSON.parse(init.body) as { input: string[] };
    sizes.push(body.input.length);
    return reply(200, vectors(body.input.length));
  };
  const provider = new HttpEmbeddingProvider({
    baseUrl: "https://example.test/v1",
    apiKey: "k",
    model: "m",
    dimensions: 3,
    maxBatch: 2,
    fetchImpl,
  });
  const out = await provider.embed(["a", "b", "c", "d", "e"]);
  assert.equal(out.length, 5, "every text gets a vector, in order");
  assert.deepEqual(sizes, [2, 2, 1], "requests are ceil(5/2) and never wider than maxBatch");
});

test("a 429 is retried, honours Retry-After, then surfaces EMBEDDING_RATE_LIMITED", async () => {
  const slept: number[] = [];
  let calls = 0;
  const fetchImpl: EmbeddingFetch = async () => {
    calls += 1;
    return calls === 1 ? reply(429, {}, { "retry-after": "1" }) : reply(200, vectors(1));
  };
  const provider = new HttpEmbeddingProvider({
    baseUrl: "https://example.test/v1",
    apiKey: "k",
    model: "m",
    dimensions: 3,
    maxRetries: 1,
    fetchImpl,
    sleepImpl: async (ms) => void slept.push(ms),
  });
  assert.equal((await provider.embed(["a"])).length, 1);
  assert.equal(calls, 2, "one retry");
  assert.equal(slept.length, 1);
  assert.ok(slept[0]! >= 1000, `Retry-After: 1 must wait at least 1000ms, waited ${slept[0]}`);

  let always = 0;
  const failing = new HttpEmbeddingProvider({
    baseUrl: "https://example.test/v1",
    apiKey: "k",
    model: "m",
    dimensions: 3,
    maxRetries: 2,
    fetchImpl: async () => {
      always += 1;
      return reply(429, {});
    },
    sleepImpl: async () => {},
  });
  await assert.rejects(
    () => failing.embed(["a"]),
    (error: unknown) => error instanceof EmbeddingError && error.code === "EMBEDDING_RATE_LIMITED",
    "exhausted retries report the rate limit, not a bare Error",
  );
  assert.equal(always, 3, "initial attempt plus maxRetries");
});

test("a 400 is not retried and reports EMBEDDING_REQUEST_REJECTED", async () => {
  let calls = 0;
  const provider = new HttpEmbeddingProvider({
    baseUrl: "https://example.test/v1",
    apiKey: "k",
    model: "m",
    dimensions: 3,
    fetchImpl: async () => {
      calls += 1;
      return reply(400, { error: "bad model" });
    },
    sleepImpl: async () => {},
  });
  await assert.rejects(
    () => provider.embed(["a"]),
    (error: unknown) => error instanceof EmbeddingError && error.code === "EMBEDDING_REQUEST_REJECTED",
  );
  assert.equal(calls, 1, "a deterministic 4xx must not be repeated");
});

test("a hung request is aborted by timeoutMs and reports EMBEDDING_TIMEOUT", async () => {
  let aborted = false;
  const provider = new HttpEmbeddingProvider({
    baseUrl: "https://example.test/v1",
    apiKey: "k",
    model: "m",
    dimensions: 3,
    timeoutMs: 20,
    maxRetries: 0,
    fetchImpl: (_url, init) =>
      new Promise((_resolve, reject) => {
        init.signal?.addEventListener("abort", () => {
          aborted = true;
          reject(new Error("aborted"));
        });
      }),
  });
  await assert.rejects(
    () => provider.embed(["a"]),
    (error: unknown) => error instanceof EmbeddingError && error.code === "EMBEDDING_TIMEOUT",
  );
  assert.ok(aborted, "the provider must abort the in-flight request");
});

test("an external signal cancels the call with EMBEDDING_ABORTED", async () => {
  const controller = new AbortController();
  const provider = new HttpEmbeddingProvider({
    baseUrl: "https://example.test/v1",
    apiKey: "k",
    model: "m",
    dimensions: 3,
    maxRetries: 2,
    fetchImpl: (_url, init) =>
      new Promise((_resolve, reject) => {
        init.signal?.addEventListener("abort", () => reject(new Error("aborted")));
        controller.abort();
      }),
    sleepImpl: async () => {},
  });
  await assert.rejects(
    () => provider.embed(["a"], { signal: controller.signal }),
    (error: unknown) => error instanceof EmbeddingError && error.code === "EMBEDDING_ABORTED",
    "a caller cancellation is not retried and is not a timeout",
  );
});

test("an empty input makes no request", async () => {
  let calls = 0;
  const provider = new HttpEmbeddingProvider({
    baseUrl: "https://example.test/v1",
    apiKey: "k",
    model: "m",
    dimensions: 3,
    fetchImpl: async () => {
      calls += 1;
      return reply(200, vectors(0));
    },
  });
  assert.deepEqual(await provider.embed([]), []);
  assert.equal(calls, 0);
});

test("a text over maxChars is refused instead of truncated", async () => {
  const provider = new HttpEmbeddingProvider({
    baseUrl: "https://example.test/v1",
    apiKey: "k",
    model: "m",
    dimensions: 3,
    maxChars: 10,
    fetchImpl: async () => reply(200, vectors(1)),
  });
  await assert.rejects(
    () => provider.embed(["x".repeat(11)]),
    (error: unknown) => error instanceof EmbeddingError && error.code === "EMBEDDING_INPUT_TOO_LONG",
  );
});

test("a non-string element is refused", async () => {
  const provider = new HttpEmbeddingProvider({
    baseUrl: "https://example.test/v1",
    apiKey: "k",
    model: "m",
    dimensions: 3,
    fetchImpl: async () => reply(200, vectors(1)),
  });
  await assert.rejects(
    () => provider.embed([42 as unknown as string]),
    (error: unknown) => error instanceof EmbeddingError && error.code === "EMBEDDING_INVALID_INPUT",
  );
});

test("a vector that does not match the configured dimensions is refused", async () => {
  const provider = new HttpEmbeddingProvider({
    baseUrl: "https://example.test/v1",
    apiKey: "k",
    model: "m",
    dimensions: 4,
    fetchImpl: async () => reply(200, vectors(1, 3)),
  });
  await assert.rejects(
    () => provider.embed(["a"]),
    (error: unknown) => error instanceof EmbeddingError && error.code === "EMBEDDING_DIMENSION_MISMATCH",
    "a 3-dim vector attached to a 4-dim model must not enter the index",
  );
});

// ---------------------------------------------------------------------------
// #175 review at 5231166c: these four were red at that tip.
// ---------------------------------------------------------------------------

test("an out-of-order response still maps each vector to its own input", async () => {
  const fetchImpl: EmbeddingFetch = async () => ({
    ok: true,
    status: 200,
    text: async () => "",
    json: async () => ({
      data: [
        { index: 1, embedding: [1, 1, 1] },
        { index: 0, embedding: [0, 0, 0] },
      ],
    }),
  });
  const provider = new HttpEmbeddingProvider({
    baseUrl: "https://example.test/v1",
    apiKey: "k",
    model: "m",
    dimensions: 3,
    fetchImpl,
  });
  assert.deepEqual(
    await provider.embed(["first", "second"]),
    [
      [0, 0, 0],
      [1, 1, 1],
    ],
    "entry.index decides the input, not the array position",
  );
});

test("a response whose body never arrives is bounded by timeoutMs", { timeout: 3000 }, async () => {
  const provider = new HttpEmbeddingProvider({
    baseUrl: "https://example.test/v1",
    apiKey: "k",
    model: "m",
    dimensions: 3,
    timeoutMs: 20,
    maxRetries: 0,
    fetchImpl: async () => ({
      ok: true,
      status: 200,
      text: async () => "",
      json: () => new Promise<unknown>(() => {}),
    }),
  });
  await assert.rejects(
    () => provider.embed(["a"]),
    (error: unknown) => error instanceof EmbeddingError && error.code === "EMBEDDING_TIMEOUT",
    "the headers arrived, the body did not; the call is still bounded",
  );
});

test("a provider error body is not copied into the message", async () => {
  const echoed = "a private fragment about an arsenic biosensor";
  const provider = new HttpEmbeddingProvider({
    baseUrl: "https://example.test/v1",
    apiKey: "k",
    model: "m",
    fetchImpl: async () => reply(400, { error: echoed }),
  });
  await assert.rejects(
    () => provider.embed(["a"]),
    (error: unknown) => {
      assert.ok(error instanceof EmbeddingError);
      assert.equal(error.code, "EMBEDDING_REQUEST_REJECTED");
      assert.ok(!error.message.includes("arsenic"), "corpus text must not reach the message");
      return true;
    },
  );
});

test("an abort during backoff does not wait the backoff out", { timeout: 3000 }, async () => {
  const controller = new AbortController();
  const provider = new HttpEmbeddingProvider({
    baseUrl: "https://example.test/v1",
    apiKey: "k",
    model: "m",
    maxRetries: 2,
    baseBackoffMs: 60_000,
    fetchImpl: async () => reply(429, {}),
    sleepImpl: () => new Promise<void>(() => {}),
  });
  const pending = provider.embed(["a"], { signal: controller.signal });
  setTimeout(() => controller.abort(), 10);
  await assert.rejects(
    () => pending,
    (error: unknown) => error instanceof EmbeddingError && error.code === "EMBEDDING_ABORTED",
    "cancelling during a 60s backoff must not take 60s",
  );
});

test("a fractional maxRetries is refused instead of disabling retries", () => {
  assert.throws(
    () =>
      new HttpEmbeddingProvider({
        baseUrl: "https://example.test/v1",
        apiKey: "k",
        model: "m",
        maxRetries: 1.5,
      }),
    /maxRetries must be a non-negative integer/,
  );
});
