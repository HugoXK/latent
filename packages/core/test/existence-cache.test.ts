import test from "node:test";
import assert from "node:assert/strict";
import {
  CachedExistenceProvider,
  FixtureExistenceProvider,
  applyExistence,
  checkClaimExistence,
  existenceKind,
  existenceValidator,
} from "../src/index.js";
import type {
  Claim,
  ExistenceProvider,
  ExistenceQuery,
  ExistenceResult,
  Source,
} from "../src/index.js";

const NOW = "2026-11-25T00:00:00Z";
const WEB = "https://example.org/blog/fake-post?utm_source=newsletter";
const PARTS = "https://parts.igem.org/Part:BBa_B0034";

function source(kind: Source["kind"], url: string): Source {
  return { kind, url, span: "a quoted span", accessed_at: NOW };
}

function claim(overrides: Partial<Claim> = {}): Claim {
  return {
    id: "clm_exist0002",
    text: "The post describes a strong ribosome binding site.",
    status: "verified",
    confidence: 0.8,
    confidence_basis: "A",
    sources: [source("web", WEB)],
    ...overrides,
  };
}

/** A clock the test controls, so a TTL never depends on wall time. */
function clock(start = 0) {
  let t = start;
  return {
    now: () => t,
    advance(ms: number) {
      t += ms;
    },
  };
}

function counting(answer: Partial<ExistenceResult> = {}): {
  provider: ExistenceProvider;
  calls: () => number;
} {
  let calls = 0;
  return {
    calls: () => calls,
    provider: {
      async check(query: ExistenceQuery): Promise<ExistenceResult> {
        calls += 1;
        return { ...query, exists: true, source: "counting", checked_at: NOW, ...answer };
      },
    },
  };
}

test("a fake web url is not verified", async () => {
  const provider = new FixtureExistenceProvider({ now: () => NOW });
  const original = claim();
  const check = await checkClaimExistence(original, provider);
  assert.equal(check.ok, false);
  assert.equal(check.results.length, 1);
  assert.equal(check.results[0]?.exists, null);
  assert.ok(check.issues.some((issue) => issue.code === "EXISTENCE_UNKNOWN"));
  assert.equal(applyExistence(original, check.results, NOW).status, "inferred");
});

test("a web url the provider knows stays verified", async () => {
  const provider = new FixtureExistenceProvider({
    exists: { web: [WEB] },
    now: () => NOW,
  });
  const original = claim();
  const check = await checkClaimExistence(original, provider);
  assert.equal(check.ok, true);
  assert.equal(check.results[0]?.exists, true);
  assert.equal(applyExistence(original, check.results, NOW).status, "verified");
});

test("wiki, dataset and experiment sources are checked too", async () => {
  const cases: Array<[Source["kind"], string]> = [
    ["wiki", "https://en.wikipedia.org/wiki/Ribosome_binding_site"],
    ["dataset", "https://doi.org/10.1234/not-a-real-dataset"],
    ["experiment", "exp_rbs_strength_0001"],
  ];
  for (const [kind, url] of cases) {
    const provider = new FixtureExistenceProvider({ now: () => NOW });
    const check = await checkClaimExistence(
      claim({ sources: [source(kind, url)] }),
      provider,
    );
    assert.equal(check.results.length, 1, `${kind} must be checked`);
    assert.equal(check.results[0]?.kind, kind, `${kind} keeps its kind`);
    assert.equal(check.ok, false, `${kind} without an answer must not pass`);
  }
});

test("an expert source is not an existence query", async () => {
  assert.equal(existenceKind(source("expert", "dr-someone")), null);
  const provider = new FixtureExistenceProvider({ now: () => NOW });
  const original = claim({ sources: [source("expert", "dr-someone")] });
  const check = await checkClaimExistence(original, provider);
  assert.deepEqual(check.results, []);
  assert.equal(check.ok, true);
  assert.equal(applyExistence(original, check.results, NOW).status, "verified");
});

test("a cache entry carries an expiry one TTL away", async () => {
  const t = clock(1_000);
  const { provider, calls } = counting();
  const cached = new CachedExistenceProvider(provider, { now: t.now });
  await cached.check({ kind: "web", id: WEB });
  const entry = cached.entry({ kind: "web", id: WEB });
  assert.ok(entry);
  assert.equal(entry.expires_at, 1_000 + 10 * 60_000);
  assert.equal(entry.ttl_ms, 10 * 60_000);
  assert.equal(entry.negative, false);
  t.advance(9 * 60_000);
  await cached.check({ kind: "web", id: WEB });
  assert.equal(calls(), 1, "a fresh entry is not re-fetched");
  t.advance(61_000);
  await cached.check({ kind: "web", id: WEB });
  assert.equal(calls(), 2, "an expired entry is re-fetched");
});

test("an unknown answer is cached for the shorter negative TTL", async () => {
  const t = clock(0);
  let online = false;
  const inner: ExistenceProvider = {
    async check(query) {
      return {
        ...query,
        exists: online ? true : null,
        source: online ? "registry" : "registry-offline",
        checked_at: NOW,
      };
    },
  };
  const cached = new CachedExistenceProvider(inner, {
    now: t.now,
    negativeTtlMs: 60_000,
  });
  await cached.check({ kind: "part", id: PARTS });
  assert.equal(cached.entry({ kind: "part", id: PARTS })?.expires_at, 60_000);
  assert.equal(cached.entry({ kind: "part", id: PARTS })?.negative, true);
  online = true;
  t.advance(59_000);
  assert.equal((await cached.check({ kind: "part", id: PARTS })).exists, null);
  t.advance(2_000);
  assert.equal((await cached.check({ kind: "part", id: PARTS })).exists, true);
});

test("an offline claim recovers once the negative entry expires", async () => {
  const t = clock(0);
  let offline = true;
  const inner: ExistenceProvider = {
    async check(query) {
      return {
        ...query,
        exists: offline ? null : true,
        source: "registry",
        checked_at: NOW,
      };
    },
  };
  const cached = new CachedExistenceProvider(inner, { now: t.now });
  const original = claim({ sources: [source("registry", PARTS)] });
  const first = await checkClaimExistence(original, cached);
  assert.equal(applyExistence(original, first.results, NOW).status, "inferred");
  offline = false;
  t.advance(61_000);
  const second = await checkClaimExistence(original, cached);
  assert.equal(applyExistence(original, second.results, NOW).status, "verified");
});

test("concurrent checks of one query share a single in-flight request", async () => {
  let calls = 0;
  const inner: ExistenceProvider = {
    async check(query) {
      calls += 1;
      await new Promise((resolve) => setTimeout(resolve, 5));
      return { ...query, exists: true, source: "slow", checked_at: NOW };
    },
  };
  const cached = new CachedExistenceProvider(inner, { rateLimitMs: 0 });
  const results = await Promise.all(
    Array.from({ length: 10 }, () => cached.check({ kind: "part", id: PARTS })),
  );
  assert.equal(calls, 1);
  assert.ok(results.every((result) => result.exists === true));
});

test("the provider sends at most four requests at a time", async () => {
  let active = 0;
  let peak = 0;
  const ids: string[] = [];
  const inner: ExistenceProvider = {
    async check(query) {
      active += 1;
      peak = Math.max(peak, active);
      ids.push(query.id);
      await new Promise((resolve) => setTimeout(resolve, 5));
      active -= 1;
      return { ...query, exists: true, source: "slow", checked_at: NOW };
    },
  };
  const cached = new CachedExistenceProvider(inner, {
    maxConcurrent: 4,
    rateLimitMs: 0,
  });
  await Promise.all(
    Array.from({ length: 10 }, (_, index) =>
      cached.check({ kind: "paper", id: `10.1234/p${index}` }),
    ),
  );
  assert.equal(peak, 4);
  assert.equal(ids.length, 10);
});

test("a provider that throws fails closed without leaking the url", async () => {
  const lines: string[] = [];
  const inner: ExistenceProvider = {
    async check() {
      throw new Error(`connect ECONNREFUSED for ${WEB}`);
    },
  };
  const cached = new CachedExistenceProvider(inner, { rateLimitMs: 0 });
  const original = claim();
  const check = await checkClaimExistence(original, cached, {
    log: (line) => lines.push(line),
  });
  assert.equal(check.ok, false);
  assert.equal(check.results[0]?.exists, null);
  assert.equal(check.results[0]?.failed, true);
  assert.ok(check.issues.some((issue) => issue.code === "EXISTENCE_UNKNOWN"));
  assert.equal(applyExistence(original, check.results, NOW).status, "unknown");
  assert.equal(lines.length, 1);
  assert.equal(
    lines[0],
    "existence check failed for web example.org: connect ECONNREFUSED for example.org",
  );
  assert.equal(lines[0]?.includes("fake-post"), false);
  assert.equal(lines[0]?.includes("utm_source"), false);
  assert.equal(check.results[0]?.detail?.includes("fake-post"), false);
});

test("an unusable cache option is refused, not silently clamped", () => {
  const { provider } = counting();
  assert.throws(
    () => new CachedExistenceProvider(provider, { maxConcurrent: 0 }),
    /maxConcurrent must be a whole number of at least 1, got 0/,
  );
  assert.throws(
    () => new CachedExistenceProvider(provider, { ttlMs: -1 }),
    /ttlMs must be a positive number, got -1/,
  );
});

test("the brief validator names the reason and only the host", async () => {
  const provider = new FixtureExistenceProvider({ now: () => NOW });
  const original = claim();
  const check = await checkClaimExistence(original, provider);
  const clean = await checkClaimExistence(
    claim({ sources: [source("web", "https://example.org/ok")] }),
    new FixtureExistenceProvider({
      exists: { web: ["https://example.org/ok"] },
      now: () => NOW,
    }),
  );
  const failed = existenceValidator([check]);
  assert.equal(failed.status, "fail");
  assert.equal(failed.detail, `${original.id}: EXISTENCE_UNKNOWN (web example.org)`);
  assert.equal(failed.detail?.includes("fake-post"), false);
  assert.equal(existenceValidator([clean]).status, "pass");
  assert.equal(existenceValidator([]).status, "skipped");
});
