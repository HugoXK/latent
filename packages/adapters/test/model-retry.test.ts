import test from "node:test";
import assert from "node:assert/strict";
import {
  BudgetExceededError,
  ModelError,
  ModelReconstructionError,
  ModelReconstructor,
} from "../src/index.js";
import type { FetchLike } from "../src/index.js";
import type { Fragment } from "@latent/core";

const fragment: Fragment = {
  id: "frg_retry0001",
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

function ok(content: string) {
  return {
    ok: true,
    status: 200,
    text: async () => content,
    json: async () => ({ choices: [{ message: { content } }] }),
  };
}

function fail(
  status: number,
  body = "nope",
  headers?: { get(name: string): string | null },
) {
  return {
    ok: false,
    status,
    text: async () => body,
    json: async () => ({}),
    ...(headers === undefined ? {} : { headers }),
  };
}

function headerMap(values: Record<string, string>) {
  const lower = new Map(
    Object.entries(values).map(([key, value]) => [key.toLowerCase(), value]),
  );
  return { get: (name: string) => lower.get(name.toLowerCase()) ?? null };
}

/** A clock and a sleep that move together, so a backoff costs no real time. */
function timeTravel(start = Date.parse("2026-12-02T00:00:00Z")) {
  let now = start;
  const sleeps: number[] = [];
  return {
    sleeps,
    clock: () => new Date(now),
    advance: (ms: number) => {
      now += ms;
    },
    now: () => now,
    sleepImpl: async (ms: number) => {
      sleeps.push(ms);
      now += ms;
    },
  };
}

function make(
  fetchImpl: FetchLike,
  options: Partial<ConstructorParameters<typeof ModelReconstructor>[0]> = {},
): ModelReconstructor {
  return new ModelReconstructor({
    baseUrl: "https://example.test/v1/",
    apiKey: "test-key",
    model: "test-model",
    fetchImpl,
    timeoutMs: 1000,
    allowPrivate: true,
    ...options,
  });
}

test("a 429 is retried and surfaced as MODEL_RATE_LIMITED after the last try", async () => {
  let calls = 0;
  const time = timeTravel();
  const model = make(
    async () => {
      calls += 1;
      return fail(429, "slow down");
    },
    { clock: time.clock, sleepImpl: time.sleepImpl, random: () => 0 },
  );
  await assert.rejects(
    () => model.reconstruct({ fragment, verticalId: "igem" }),
    (error: unknown) =>
      error instanceof ModelReconstructionError &&
      error.code === "MODEL_RATE_LIMITED",
  );
  assert.equal(calls, 3, "one request plus the two default retries");
});

test("a transient 5xx is retried and the later answer is returned", async () => {
  let calls = 0;
  const time = timeTravel();
  const model = make(
    async () => {
      calls += 1;
      if (calls <= 2) return fail(500, "upstream");
      return ok(JSON.stringify(valid));
    },
    { clock: time.clock, sleepImpl: time.sleepImpl, random: () => 0 },
  );
  const out = await model.reconstruct({ fragment, verticalId: "igem" });
  assert.equal(out.title, "soil biosensor");
  assert.equal(calls, 3);
  assert.deepEqual(time.sleeps, [200, 400], "the backoff doubles per attempt");
});

test("a NaN maxRetries falls back to the default instead of making zero requests", async () => {
  let calls = 0;
  const time = timeTravel();
  const model = make(
    async () => {
      calls += 1;
      return ok(JSON.stringify(valid));
    },
    { clock: time.clock, sleepImpl: time.sleepImpl, maxRetries: Number.NaN },
  );
  const out = await model.reconstruct({ fragment, verticalId: "igem" });
  assert.equal(out.title, "soil biosensor");
  assert.equal(calls, 1, "the loop ran the first attempt; it did not see NaN");
});

test("a 401 is an auth fault and is not retried", async () => {
  let calls = 0;
  const time = timeTravel();
  const model = make(
    async () => {
      calls += 1;
      return fail(401, "bad key");
    },
    { clock: time.clock, sleepImpl: time.sleepImpl },
  );
  await assert.rejects(
    () => model.reconstruct({ fragment, verticalId: "igem" }),
    (error: unknown) =>
      error instanceof ModelReconstructionError && error.code === "MODEL_AUTH",
  );
  assert.equal(calls, 1);
});

test("a 400 keeps MODEL_HTTP_ERROR and is not retried", async () => {
  let calls = 0;
  const time = timeTravel();
  const model = make(
    async () => {
      calls += 1;
      return fail(400, "bad request");
    },
    { clock: time.clock, sleepImpl: time.sleepImpl },
  );
  await assert.rejects(
    () => model.reconstruct({ fragment, verticalId: "igem" }),
    (error: unknown) =>
      error instanceof ModelReconstructionError &&
      error.code === "MODEL_HTTP_ERROR",
  );
  assert.equal(calls, 1);
});

test("Retry-After in seconds wins over the computed backoff", async () => {
  let calls = 0;
  const time = timeTravel();
  const model = make(
    async () => {
      calls += 1;
      if (calls === 1) {
        return fail(429, "slow down", headerMap({ "Retry-After": "2" }));
      }
      return ok(JSON.stringify(valid));
    },
    { clock: time.clock, sleepImpl: time.sleepImpl, random: () => 0 },
  );
  await model.reconstruct({ fragment, verticalId: "igem" });
  assert.deepEqual(time.sleeps, [2000]);
});

test("Retry-After as an HTTP date becomes a delay from now", async () => {
  let calls = 0;
  const time = timeTravel();
  const retryAt = new Date(time.now() + 3000).toUTCString();
  const model = make(
    async () => {
      calls += 1;
      if (calls === 1) {
        return fail(503, "unavailable", headerMap({ "Retry-After": retryAt }));
      }
      return ok(JSON.stringify(valid));
    },
    { clock: time.clock, sleepImpl: time.sleepImpl, random: () => 0 },
  );
  await model.reconstruct({ fragment, verticalId: "igem" });
  assert.deepEqual(time.sleeps, [3000]);
});

test("a malformed Retry-After falls back to the computed backoff", async () => {
  let calls = 0;
  const time = timeTravel();
  const model = make(
    async () => {
      calls += 1;
      if (calls === 1) {
        return fail(429, "slow down", headerMap({ "Retry-After": "soon" }));
      }
      return ok(JSON.stringify(valid));
    },
    { clock: time.clock, sleepImpl: time.sleepImpl, random: () => 0, retryBaseMs: 50 },
  );
  await model.reconstruct({ fragment, verticalId: "igem" });
  assert.deepEqual(time.sleeps, [50]);
});

test("the total deadline fails the call instead of spending another retry", async () => {
  let calls = 0;
  const time = timeTravel();
  const model = make(
    async () => {
      calls += 1;
      return fail(500, "upstream");
    },
    {
      clock: time.clock,
      sleepImpl: time.sleepImpl,
      random: () => 0,
      retryBaseMs: 1000,
      deadlineMs: 1500,
    },
  );
  await assert.rejects(
    () => model.reconstruct({ fragment, verticalId: "igem" }),
    (error: unknown) =>
      error instanceof ModelReconstructionError &&
      error.code === "MODEL_TIMEOUT",
  );
  assert.equal(calls, 2, "the second backoff would cross the deadline");
});

test("a network error is retried once and then surfaced as MODEL_NETWORK", async () => {
  let calls = 0;
  const time = timeTravel();
  const model = make(
    async () => {
      calls += 1;
      throw new Error("ECONNRESET");
    },
    {
      clock: time.clock,
      sleepImpl: time.sleepImpl,
      random: () => 0,
      maxRetries: 1,
    },
  );
  await assert.rejects(
    () => model.reconstruct({ fragment, verticalId: "igem" }),
    (error: unknown) =>
      error instanceof ModelReconstructionError &&
      error.code === "MODEL_NETWORK",
  );
  assert.equal(calls, 2);
});

test("a request that never answers aborts into MODEL_TIMEOUT", async () => {
  const model = make(
    (_url, init) =>
      new Promise((_resolve, reject) => {
        init.signal.addEventListener("abort", () =>
          reject(new Error("aborted")),
        );
      }),
    { timeoutMs: 30, maxRetries: 0 },
  );
  await assert.rejects(
    () => model.reconstruct({ fragment, verticalId: "igem" }),
    (error: unknown) =>
      error instanceof ModelReconstructionError &&
      error.code === "MODEL_TIMEOUT",
  );
});

test("the breaker opens after five 5xx and refuses without a request", async () => {
  let calls = 0;
  let upstream: "down" | "up" = "down";
  const time = timeTravel();
  const model = make(
    async () => {
      calls += 1;
      return upstream === "down" ? fail(500, "upstream") : ok(JSON.stringify(valid));
    },
    {
      clock: time.clock,
      sleepImpl: time.sleepImpl,
      maxRetries: 0,
    },
  );
  const failOnce = () =>
    assert.rejects(
      () => model.reconstruct({ fragment, verticalId: "igem" }),
      (error: unknown) =>
        error instanceof ModelReconstructionError &&
        error.code === "MODEL_UPSTREAM_5XX",
    );
  for (let i = 0; i < 4; i += 1) await failOnce();
  assert.equal(model.breakerState, "closed", "four failures are not enough");
  await failOnce();
  assert.equal(model.breakerState, "open");
  assert.equal(calls, 5);

  await assert.rejects(
    () => model.reconstruct({ fragment, verticalId: "igem" }),
    (error: unknown) =>
      error instanceof ModelReconstructionError &&
      error.code === "MODEL_CIRCUIT_OPEN",
  );
  assert.equal(calls, 5, "an open breaker spends no request");

  time.advance(60_000);
  assert.equal(model.breakerState, "closed", "the cooldown closes it again");
  upstream = "up";
  const out = await model.reconstruct({ fragment, verticalId: "igem" });
  assert.equal(out.title, "soil biosensor");
  assert.equal(calls, 6, "the probe request goes out after the cooldown");
});

test("a client error does not count toward the breaker", async () => {
  const time = timeTravel();
  let calls = 0;
  const model = make(
    async () => {
      calls += 1;
      return fail(400, "bad request");
    },
    {
      clock: time.clock,
      sleepImpl: time.sleepImpl,
      maxRetries: 0,
      breakerThreshold: 1,
    },
  );
  for (let i = 0; i < 3; i += 1) {
    await assert.rejects(
      () => model.reconstruct({ fragment, verticalId: "igem" }),
      (error: unknown) =>
        error instanceof ModelReconstructionError &&
        error.code === "MODEL_HTTP_ERROR",
    );
  }
  assert.equal(calls, 3, "a 400 keeps reaching the provider");
  assert.equal(model.breakerState, "closed");
});

test("every model failure shares one class and one code enum", () => {
  const budget = new BudgetExceededError("job", 2, 1);
  assert.ok(budget instanceof ModelError, "a budget refusal is a model failure");
  assert.equal(budget.code, "MODEL_BUDGET_EXCEEDED");
  const timeout = new ModelReconstructionError("MODEL_TIMEOUT", "no answer");
  assert.ok(timeout instanceof ModelError);
  assert.equal(timeout.code, "MODEL_TIMEOUT");
});

test("an invalid answer does not get a fresh deadline", async () => {
  let calls = 0;
  const time = timeTravel();
  const model = make(
    async () => {
      calls += 1;
      // The first answer is unusable and the retry lands past the budget: a
      // per-call deadline would hand it 1000ms more and return success at 1200.
      time.advance(600);
      return calls === 1 ? ok("not json") : ok(JSON.stringify(valid));
    },
    {
      clock: time.clock,
      sleepImpl: time.sleepImpl,
      random: () => 0,
      retryBaseMs: 50,
      deadlineMs: 1000,
      timeoutMs: 5000,
    },
  );
  await assert.rejects(
    () => model.reconstruct({ fragment, verticalId: "igem" }),
    (error: unknown) =>
      error instanceof ModelReconstructionError &&
      error.code === "MODEL_TIMEOUT",
  );
  assert.equal(calls, 2, "both calls ran, and the second one had no budget left");
});

test("the total deadline fires before the single-request timeout", async () => {
  const started = Date.now();
  let calls = 0;
  const model = make(
    (_url, init) => {
      calls += 1;
      return new Promise((_resolve, reject) => {
        init.signal.addEventListener("abort", () => reject(new Error("aborted")));
      });
    },
    { timeoutMs: 5000, deadlineMs: 120, maxRetries: 0 },
  );
  await assert.rejects(
    () => model.reconstruct({ fragment, verticalId: "igem" }),
    (error: unknown) =>
      error instanceof ModelReconstructionError &&
      error.code === "MODEL_TIMEOUT",
  );
  assert.equal(calls, 1);
  const elapsed = Date.now() - started;
  assert.ok(
    elapsed < 2000,
    `a 120ms deadline must win over a 5000ms request timeout; took ${elapsed}ms`,
  );
});

test("an abort inside the body read is a timeout, not an empty answer", async () => {
  const model = make(
    (_url, init) => ({
      ok: true,
      status: 200,
      text: async () => "",
      json: () =>
        new Promise((_resolve, reject) => {
          init.signal.addEventListener("abort", () => reject(new Error("aborted")));
        }),
    }) as never,
    { timeoutMs: 30, maxRetries: 0 },
  );
  await assert.rejects(
    () => model.reconstruct({ fragment, verticalId: "igem" }),
    (error: unknown) =>
      error instanceof ModelReconstructionError &&
      error.code === "MODEL_TIMEOUT",
  );
});
