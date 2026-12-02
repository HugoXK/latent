import test from "node:test";
import assert from "node:assert/strict";
import {
  BudgetExceededError,
  ModelError,
  ModelReconstructionError,
  ModelReconstructor,
  reconstructorFromEnv,
} from "../src/index.js";
import type { BudgetGuard, FetchLike, UsagePrices } from "../src/index.js";
import type { Fragment, UsageRecord, UsageTotals } from "@latent/core";

const fragment: Fragment = {
  id: "frg_budget0001",
  captured_at: "2026-12-01T00:00:00Z",
  kind: "text",
  content: "a low-cost arsenic biosensor for field use",
  privacy: "team",
};

const valid = {
  title: "arsenic biosensor",
  one_liner: "A field arsenic biosensor.",
  hypotheses: [
    {
      variant: "conservative",
      statement: "Reuse a characterised reporter.",
      confidence: 0.4,
      confidence_basis: "C",
    },
    {
      variant: "ambitious",
      statement: "Change host and readout.",
      confidence: 0.3,
      confidence_basis: "C",
    },
    {
      variant: "cross_domain",
      statement: "Borrow an electrochemical readout.",
      confidence: 0.2,
      confidence_basis: "C",
    },
  ],
  assumptions: [{ statement: "The readout is quantitative.", risk: "high" }],
  claims: [
    {
      text: "The host is not confirmed.",
      status: "unknown",
      confidence: 0.2,
      confidence_basis: "C",
    },
  ],
  open_questions: [
    {
      question: "What is the one measurable number?",
      expected_information_gain: 0.7,
    },
  ],
};

type Event = { type: string; subject: string; data: unknown };

class FakeUsageStore {
  readonly rows: UsageRecord[] = [];
  readonly events: Event[] = [];

  record(usage: UsageRecord): void {
    this.rows.push(usage);
  }

  totals(query: { jobId?: string; day?: string } = {}): UsageTotals {
    const rows = this.rows.filter(
      (row) =>
        (query.jobId === undefined || row.job_id === query.jobId) &&
        (query.day === undefined || row.at.startsWith(query.day)),
    );
    return {
      calls: rows.length,
      prompt_tokens: rows.reduce((n, row) => n + row.prompt_tokens, 0),
      completion_tokens: rows.reduce((n, row) => n + row.completion_tokens, 0),
      cost_cny: rows.reduce((n, row) => n + row.cost_cny, 0),
    };
  }

  spent(query: { jobId?: string; day?: string }): number {
    return this.totals(query).cost_cny;
  }

  appendEvent(type: string, subject: string, data: unknown = {}): string {
    this.events.push({ type, subject, data });
    return `evt_${this.events.length}`;
  }
}

function reply(
  content: unknown,
  options: { finishReason?: string; usage?: unknown } = {},
) {
  const body = {
    choices: [
      {
        message: {
          content:
            typeof content === "string" ? content : JSON.stringify(content),
        },
        ...(options.finishReason ? { finish_reason: options.finishReason } : {}),
      },
    ],
    ...(options.usage ? { usage: options.usage } : {}),
  };
  return {
    ok: true,
    status: 200,
    text: async () => JSON.stringify(body),
    json: async () => body,
  };
}

function make(
  fetchImpl: FetchLike,
  options: {
    maxTokens?: number;
    prices?: UsagePrices;
    meter?: FakeUsageStore;
    budget?: BudgetGuard;
    events?: { appendEvent(type: string, subject: string, data?: unknown): string };
    jobCapCny?: number;
    dailyCapCny?: number;
    clock?: () => Date;
  } = {},
): ModelReconstructor {
  return new ModelReconstructor({
    baseUrl: "https://example.test/v1/",
    apiKey: "test-key",
    model: "test-model",
    fetchImpl,
    timeoutMs: 1000,
    allowPrivate: true,
    ...(options.meter && !options.events
      ? { events: options.meter as never }
      : {}),
    ...options,
  });
}

test("the request carries max_tokens, 1024 when configured and 2048 by default", async () => {
  const bodies: Array<Record<string, unknown>> = [];
  const capture: FetchLike = async (_url, init) => {
    bodies.push(JSON.parse(String(init?.body)) as Record<string, unknown>);
    return reply(valid);
  };
  await make(capture, { maxTokens: 1024 }).reconstruct({
    fragment,
    verticalId: "igem",
  });
  await make(capture).reconstruct({ fragment, verticalId: "igem" });
  assert.equal(bodies[0]?.max_tokens, 1024);
  assert.equal(bodies[1]?.max_tokens, 2048);
});

test("LATENT_MAX_TOKENS reaches the request body through reconstructorFromEnv", async () => {
  const seen: Array<Record<string, unknown>> = [];
  const original = globalThis.fetch;
  globalThis.fetch = (async (_url: string, init?: { body?: unknown }) => {
    seen.push(JSON.parse(String(init?.body)) as Record<string, unknown>);
    return reply(valid);
  }) as unknown as typeof globalThis.fetch;
  try {
    const model = reconstructorFromEnv({
      LATENT_RECONSTRUCTOR: "model",
      LATENT_MODEL_BASE_URL: "https://example.test/v1",
      LATENT_MODEL_API_KEY: "test-key",
      LATENT_MODEL_NAME: "test-model",
      LATENT_MODEL_SEND_PRIVATE: "true",
      LATENT_MAX_TOKENS: "512",
    } as NodeJS.ProcessEnv);
    await model.reconstruct({ fragment, verticalId: "igem" });
  } finally {
    globalThis.fetch = original;
  }
  assert.equal(seen[0]?.max_tokens, 512);
});

test("a priced call records one usage row with the CNY cost", async () => {
  const store = new FakeUsageStore();
  const model = make(
    async () =>
      reply(valid, { usage: { prompt_tokens: 100, completion_tokens: 50 } }),
    {
      meter: store,
      prices: { inputPer1kCny: 1, outputPer1kCny: 1 },
      clock: () => new Date("2026-12-01T10:00:00Z"),
    },
  );
  await model.reconstruct({ fragment, verticalId: "igem" });
  assert.equal(store.rows.length, 1);
  const row = store.rows[0];
  assert.equal(row?.job_id, "frg_budget0001");
  assert.equal(row?.model, "test-model");
  assert.equal(row?.prompt_tokens, 100);
  assert.equal(row?.completion_tokens, 50);
  assert.equal(row?.cost_cny, 0.15);
  assert.equal(row?.at, "2026-12-01T10:00:00.000Z");
  assert.deepEqual(store.totals({ jobId: "frg_budget0001" }), {
    calls: 1,
    prompt_tokens: 100,
    completion_tokens: 50,
    cost_cny: 0.15,
  });
});

test("a truncated response is refused before parsing and is still metered", async () => {
  const store = new FakeUsageStore();
  const model = make(
    async () =>
      reply('{"title": "arsenic", "hypotheses": [', {
        finishReason: "length",
        usage: { prompt_tokens: 100, completion_tokens: 50 },
      }),
    {
      meter: store,
      prices: { inputPer1kCny: 1, outputPer1kCny: 1 },
    },
  );
  await assert.rejects(
    () => model.reconstruct({ fragment, verticalId: "igem" }),
    (error: unknown) =>
      error instanceof ModelReconstructionError &&
      error.code === "MODEL_OUTPUT_TRUNCATED",
  );
  assert.equal(store.rows.length, 1);
  assert.equal(store.rows[0]?.outcome, "truncated");
  assert.equal(store.rows[0]?.cost_cny, 0.15, "a cut-off call still costs money");
  assert.deepEqual(
    store.events.map((event) => event.type),
    ["model.truncated"],
  );
  assert.equal(store.events[0]?.subject, "frg_budget0001");
});

test("a job over its cap is refused before fetch and records no second row", async () => {
  const store = new FakeUsageStore();
  let calls = 0;
  const model = make(
    async () => {
      calls += 1;
      return reply(valid, {
        usage: { prompt_tokens: 20, completion_tokens: 0 },
      });
    },
    {
      meter: store,
      budget: store,
      maxTokens: 1,
      prices: { inputPer1kCny: 1, outputPer1kCny: 1 },
      // 229 system + 1367 prompt characters = 1.596 CNY of input at 1 CNY/1k,
      // plus 0.001 for the output allowance: 1.597 per call. The first call
      // records 0.02, so the second needs 1.617 and is refused at 1.61.
      jobCapCny: 1.61,
      clock: () => new Date("2026-12-01T10:00:00Z"),
    },
  );
  await model.reconstruct({ fragment, verticalId: "igem" });
  await assert.rejects(
    () => model.reconstruct({ fragment, verticalId: "igem" }),
    (error: unknown) =>
      error instanceof ModelError &&
      error instanceof BudgetExceededError &&
      error.limit === "job" &&
      // #179 AC1 names this code; the class keeps its own name for callers that
      // already catch `BudgetExceededError` (#333 review B1).
      error.code === "MODEL_BUDGET_EXCEEDED",
  );
  assert.equal(calls, 1, "the refused call must not reach fetch");
  assert.equal(store.rows.length, 1);
  const exceeded = store.events.find((event) => event.type === "budget.exceeded");
  assert.ok(exceeded, "budget.exceeded event is recorded");
  const data = exceeded?.data as { requested_cny?: number; limit?: string };
  assert.equal(data.limit, "job");
  assert.equal(typeof data.requested_cny, "number");
});

test("a day over its cap is refused, and the next UTC day admits calls again", async () => {
  const store = new FakeUsageStore();
  let now = new Date("2026-12-01T10:00:00Z");
  let calls = 0;
  const model = make(
    async () => {
      calls += 1;
      return reply(valid, {
        usage: { prompt_tokens: 20, completion_tokens: 1000 },
      });
    },
    {
      meter: store,
      budget: store,
      maxTokens: 1,
      prices: { inputPer1kCny: 1, outputPer1kCny: 1 },
      // estimate 1.597 per call; each admitted call records 0.02 input + 1.0
      // output, so 2.04 is spent before the third call asks for 1.597 more.
      dailyCapCny: 3.6,
      clock: () => now,
    },
  );
  await model.reconstruct({ fragment, verticalId: "igem", jobId: "job_a" });
  await model.reconstruct({ fragment, verticalId: "igem", jobId: "job_b" });
  await assert.rejects(
    () => model.reconstruct({ fragment, verticalId: "igem", jobId: "job_c" }),
    (error: unknown) =>
      error instanceof BudgetExceededError && error.limit === "day",
  );
  assert.equal(calls, 2);
  assert.equal(
    store.events.filter((event) => event.type === "budget.exceeded").length,
    1,
  );
  now = new Date("2026-12-02T00:01:00Z");
  await model.reconstruct({ fragment, verticalId: "igem", jobId: "job_d" });
  assert.equal(calls, 3);
});

test("without prices the row costs zero and usage.unpriced says so", async () => {
  const store = new FakeUsageStore();
  const model = make(
    async () =>
      reply(valid, { usage: { prompt_tokens: 100, completion_tokens: 50 } }),
    { meter: store },
  );
  await model.reconstruct({ fragment, verticalId: "igem" });
  assert.equal(store.rows.length, 1);
  assert.equal(store.rows[0]?.cost_cny, 0);
  const unpriced = store.events.find((event) => event.type === "usage.unpriced");
  assert.ok(unpriced, "usage.unpriced is recorded instead of silent zero cost");
  const data = unpriced?.data as { model?: string; prompt_tokens?: number };
  assert.equal(data.model, "test-model");
  assert.equal(data.prompt_tokens, 100);
});

test("two overlapping calls at a 0.03 day cap accept exactly one", async () => {
  const store = new FakeUsageStore();
  let calls = 0;
  let release: (() => void) | undefined;
  const inFlight = new Promise<void>((resolve) => {
    release = resolve;
  });
  const model = make(
    async () => {
      calls += 1;
      if (calls === 1) await inFlight;
      return reply(valid, { usage: { prompt_tokens: 20, completion_tokens: 1 } });
    },
    {
      meter: store,
      budget: store,
      maxTokens: 1,
      // estimate 0.025 per call; the second overlapping call would need 0.05
      prices: { inputPer1kCny: 0, outputPer1kCny: 25 },
      dailyCapCny: 0.03,
      clock: () => new Date("2026-12-01T10:00:00Z"),
    },
  );
  const first = model.reconstruct({
    fragment,
    verticalId: "igem",
    jobId: "job_first",
  });
  const second = model.reconstruct({
    fragment,
    verticalId: "igem",
    jobId: "job_second",
  });
  await assert.rejects(
    second,
    (error: unknown) =>
      error instanceof BudgetExceededError && error.limit === "day",
  );
  release?.();
  await first;
  assert.equal(calls, 1, "exactly one of the two calls reaches fetch");
  assert.equal(store.rows.length, 1, "exactly one accepted call");
  assert.ok(
    store.spent({ day: "2026-12-01" }) <= 0.03,
    "the ledger stays at or under the cap",
  );
});

test("the estimate charges one token per character, so CJK cannot slip under a cap", async () => {
  const store = new FakeUsageStore();
  let calls = 0;
  const model = make(
    async () => {
      calls += 1;
      return reply(valid, {
        usage: { prompt_tokens: 8000, completion_tokens: 100 },
      });
    },
    {
      meter: store,
      budget: store,
      maxTokens: 2048,
      prices: { inputPer1kCny: 1, outputPer1kCny: 1 },
      dailyCapCny: 5,
    },
  );
  await assert.rejects(
    () =>
      model.reconstruct({
        fragment: { ...fragment, content: "\u6297".repeat(8000) },
        verticalId: "igem",
      }),
    (error: unknown) =>
      error instanceof BudgetExceededError && error.limit === "day",
  );
  assert.equal(calls, 0, "the over-cap call must not reach fetch");
  assert.equal(store.rows.length, 0);
});

test("a priced call without usage is charged the upper bound and marked usage.missing", async () => {
  const store = new FakeUsageStore();
  const model = make(async () => reply(valid), {
    meter: store,
    prices: { inputPer1kCny: 1, outputPer1kCny: 1 },
    maxTokens: 1,
  });
  const output = await model.reconstruct({ fragment, verticalId: "igem" });
  assert.equal(output.hypotheses.length, 3);
  assert.equal(store.rows.length, 1);
  assert.equal(store.rows[0]?.prompt_tokens, 0);
  assert.equal(store.rows[0]?.completion_tokens, 0);
  assert.equal(
    store.rows[0]?.cost_cny,
    1.597,
    "the row carries the pre-call upper bound, not a free zero",
  );
  assert.deepEqual(
    store.events.map((event) => event.type),
    ["usage.missing"],
  );
  const data = store.events[0]?.data as { model?: string; charged_cny?: number };
  assert.equal(data.model, "test-model");
  assert.equal(data.charged_cny, 1.597);
});

test("a ledger failure is not retried as a second paid call", async () => {
  class FailingStore extends FakeUsageStore {
    override record(): void {
      throw new Error("disk full");
    }
  }
  const store = new FailingStore();
  let calls = 0;
  const model = make(
    async () => {
      calls += 1;
      return reply(valid, { usage: { prompt_tokens: 20, completion_tokens: 0 } });
    },
    { meter: store, prices: { inputPer1kCny: 1, outputPer1kCny: 1 } },
  );
  await assert.rejects(
    () => model.reconstruct({ fragment, verticalId: "igem" }),
    (error: unknown) =>
      error instanceof Error &&
      error.message === "disk full" &&
      !(error instanceof ModelReconstructionError),
  );
  assert.equal(calls, 1, "a storage error must not become a paid retry");
});

test("a cap without unit prices is refused at configuration time", () => {
  assert.throws(
    () => make(async () => reply(valid), { jobCapCny: 10 }),
    /spend cap needs both unit prices/,
  );
  assert.throws(
    () =>
      make(async () => reply(valid), {
        dailyCapCny: 10,
        maxTokens: 1,
      }),
    /spend cap needs both unit prices/,
  );
});

test("a cap without a budget guard is refused at configuration time", () => {
  assert.throws(
    () =>
      make(async () => reply(valid), {
        jobCapCny: 10,
        prices: { inputPer1kCny: 1, outputPer1kCny: 1 },
      }),
    (error: unknown) =>
      error instanceof Error &&
      /LATENT_JOB_BUDGET_CNY|LATENT_DAILY_BUDGET_CNY/.test(error.message) &&
      /wiring\.budget/.test(error.message),
    "a cap with no guard can never fire, so it must not construct",
  );
  assert.throws(
    () =>
      make(async () => reply(valid), {
        dailyCapCny: 10,
        prices: { inputPer1kCny: 1, outputPer1kCny: 1 },
      }),
    /wiring\.budget/,
  );
  assert.throws(
    () =>
      reconstructorFromEnv(
        {
          LATENT_RECONSTRUCTOR: "model",
          LATENT_MODEL_BASE_URL: "https://example.test/v1",
          LATENT_MODEL_API_KEY: "test-key",
          LATENT_MODEL_NAME: "test-model",
          LATENT_JOB_BUDGET_CNY: "0.5",
          LATENT_PRICE_INPUT_CNY_PER_1K: "1",
          LATENT_PRICE_OUTPUT_CNY_PER_1K: "1",
        } as NodeJS.ProcessEnv,
        {},
      ),
    /wiring\.budget/,
    "the env factory must refuse a cap whose guard the embedder never wired",
  );
});

test("a rejected response is metered, so rejected calls cannot bypass the cap", async () => {
  const store = new FakeUsageStore();
  let calls = 0;
  const model = make(
    async () => {
      calls += 1;
      return reply(
        calls === 1 ? '{not json' : valid,
        { usage: { prompt_tokens: 100, completion_tokens: 50 } },
      );
    },
    {
      meter: store,
      budget: store,
      maxTokens: 1,
      prices: { inputPer1kCny: 1, outputPer1kCny: 1 },
      jobCapCny: 1.89,
    },
  );
  await model.reconstruct({ fragment, verticalId: "igem" });
  assert.deepEqual(
    store.rows.map((row) => row.outcome),
    ["rejected", "accepted"],
    "the rejected first attempt is a paid row",
  );
  assert.equal(store.spent({ jobId: "frg_budget0001" }), 0.3);
  // The next reconstruction needs 1.597 of estimate on top of 0.3 spent, so
  // the rejected attempt is what makes this refusal happen at all.
  await assert.rejects(
    () => model.reconstruct({ fragment, verticalId: "igem" }),
    (error: unknown) =>
      error instanceof BudgetExceededError && error.limit === "job",
  );
  assert.equal(calls, 2, "the refusal happens before a third paid call");
});
