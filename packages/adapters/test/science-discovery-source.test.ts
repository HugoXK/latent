import test from "node:test";
import assert from "node:assert/strict";
import {
  FixtureScienceDiscoverySource,
  ResearchConfigError,
  ResearchHttpError,
  ResearchParseError,
  ResearchTimeoutError,
  ScienceDiscoverySourceAdapter,
} from "../src/index.js";
import type { FixtureSourceDocument } from "../src/index.js";
import { acquireSource, hashContent } from "@latent/core";
import type { Claim, SourceCandidate } from "@latent/core";

const NOW = "2025-01-02T03:04:05.000Z";
const TOKEN = "sentinel-token-709-never-leaves-the-header";
const QUERY = "sentinel private query 709";
const ENDPOINT = "https://research.sciencediscovery.test";
const SEARCH_PATH = "/v1/literature/search";
const FETCH_PATH = "/v1/literature/fetch";
const REMOTE_BODY = "sentinel remote body 709";

const CANDIDATE: SourceCandidate = {
  id: "sd-709-1",
  url: "https://example.org/sd-709-1",
  title: "A stable ScienceDiscovery hit",
  kind: "paper",
  published_at: "2020-01-01",
};

const CONTENT = "The readout is quantitative and reproducible across runs.";

const SEARCH_BODY = { hits: [CANDIDATE] };

const FETCH_BODY = {
  hit: {
    url: CANDIDATE.url,
    title: CANDIDATE.title,
    published_at: CANDIDATE.published_at,
    license: "CC-BY-4.0",
    content: CONTENT,
    // The adapter must never trust provenance the service reports for itself.
    retrieved_at: "1999-01-01T00:00:00.000Z",
    content_hash: "not-the-hash-of-the-content",
  },
};

const LIVE_ENV = {
  LATENT_RESEARCH_LIVE: "1",
  LATENT_RESEARCH_TOKEN: TOKEN,
};

const DOCUMENTS: FixtureSourceDocument[] = [
  {
    query: "readout host matrix",
    candidate: CANDIDATE,
    content: CONTENT,
    license: "CC-BY-4.0",
    retrieved_at: "2024-01-01T00:00:00.000Z",
  },
  {
    query: "unrelated topic",
    candidate: {
      id: "sd-709-2",
      url: "https://example.org/sd-709-2",
      title: "Unrelated",
      kind: "web",
      published_at: null,
    },
    content: "Nothing is shared with the readout query.",
  },
];

const CLAIM: Claim = {
  id: "clm_sd7090001",
  text: "The readout is quantitative.",
  status: "inferred",
  confidence: 0.6,
  confidence_basis: "B",
  sources: [],
};

interface FetchCall {
  url: URL;
  init?: RequestInit;
}

function serviceFetch(
  handler?: (url: URL, init?: RequestInit) => Promise<Response> | Response,
): { fetch: typeof fetch; calls: FetchCall[] } {
  const calls: FetchCall[] = [];
  const fetchImpl = (async (
    input: string | URL | Request,
    init?: RequestInit,
  ): Promise<Response> => {
    const url =
      typeof input === "string"
        ? new URL(input)
        : input instanceof URL
          ? input
          : new URL(input.url);
    calls.push({ url, init });
    if (handler) return handler(url, init);
    const body = url.pathname.endsWith(SEARCH_PATH) ? SEARCH_BODY : FETCH_BODY;
    return new Response(JSON.stringify(body), {
      status: 200,
      headers: { "content-type": "application/json" },
    });
  }) as typeof fetch;
  return { fetch: fetchImpl, calls };
}

function serviceFetchWithId(id?: string): {
  fetch: typeof fetch;
  calls: FetchCall[];
} {
  return serviceFetch((url) => {
    const body = url.pathname.endsWith(SEARCH_PATH)
      ? SEARCH_BODY
      : { hit: id === undefined ? FETCH_BODY.hit : { ...FETCH_BODY.hit, id } };
    return new Response(JSON.stringify(body), { status: 200 });
  });
}

function live(
  options: {
    env?: NodeJS.ProcessEnv;
    fetch?: typeof fetch;
    endpoint?: string;
    now?: () => string;
    timeoutMs?: number;
    maxResponseBytes?: number;
  } = {},
): ScienceDiscoverySourceAdapter {
  return new ScienceDiscoverySourceAdapter({
    endpoint: options.endpoint ?? ENDPOINT,
    env: options.env ?? LIVE_ENV,
    fetch: options.fetch,
    now: options.now ?? (() => NOW),
    timeoutMs: options.timeoutMs,
    maxResponseBytes: options.maxResponseBytes,
  });
}

function bodyOf(call: FetchCall | undefined): Record<string, unknown> {
  assert.ok(call, "expected a fetch call");
  const init = call.init;
  assert.ok(init, "expected fetch init");
  assert.equal(typeof init.body, "string");
  return JSON.parse(init.body as string) as Record<string, unknown>;
}

test("the fixture adapter is deterministic, offline and keeps its provenance", async () => {
  const adapter = new FixtureScienceDiscoverySource(DOCUMENTS, {
    now: () => NOW,
  });
  assert.equal(adapter.id, "science-discovery-fixture");
  const first = await adapter.search("readout host matrix");
  const second = await adapter.search("readout host matrix");
  assert.deepEqual(first, [CANDIDATE]);
  assert.deepEqual(second, first);

  const [candidate] = first;
  assert.ok(candidate);
  const fetched = await adapter.fetch(candidate, { now: NOW });
  assert.equal(fetched.content, CONTENT);
  assert.equal(fetched.content_hash, hashContent(CONTENT));
  assert.equal(fetched.retrieved_at, NOW);
  assert.equal(fetched.url, CANDIDATE.url);
  assert.equal(fetched.license, "CC-BY-4.0");
});

test("the live adapter refuses to start unless the flag is exactly 1", async () => {
  for (const value of [undefined, "", "0", "true", "TRUE", "1 "]) {
    const calls: FetchCall[] = [];
    const fetchImpl = (async (
      input: string | URL | Request,
      init?: RequestInit,
    ): Promise<Response> => {
      calls.push({ url: new URL(String(input)), init });
      throw new Error("the live adapter must not call fetch while disabled");
    }) as typeof fetch;
    const adapter = live({
      env: value === undefined ? {} : { LATENT_RESEARCH_LIVE: value, LATENT_RESEARCH_TOKEN: TOKEN },
      fetch: fetchImpl,
    });
    await assert.rejects(adapter.search(QUERY), ResearchConfigError);
    await assert.rejects(adapter.fetch(CANDIDATE), ResearchConfigError);
    assert.equal(calls.length, 0);
  }
});

test("the live request keeps the token in the Authorization header and the query in the body", async () => {
  const service = serviceFetch();
  const adapter = live({ fetch: service.fetch });
  const hits = await adapter.search(QUERY, { limit: 2, cutoff: "2024-12-31" });
  assert.deepEqual(hits, [CANDIDATE]);
  const [call] = service.calls;
  assert.ok(call);
  assert.equal(call.url.origin + call.url.pathname, `${ENDPOINT}${SEARCH_PATH}`);
  assert.equal(call.url.search, "");
  assert.equal(call.url.href.includes(TOKEN), false);
  assert.equal(call.url.href.includes(QUERY), false);
  assert.equal(new Headers(call.init?.headers).get("authorization"), `Bearer ${TOKEN}`);
  assert.equal(call.url.href.includes(REMOTE_BODY), false);
  assert.equal(call.init?.method, "POST");
  const body = bodyOf(call);
  assert.deepEqual(body, { query: QUERY, limit: 2, cutoff: "2024-12-31" });
  assert.equal(JSON.stringify(body).includes(TOKEN), false);
});

test("the live request carries only the query, cutoff and limit from the caller", async () => {
  const service = serviceFetch();
  const adapter = live({ fetch: service.fetch });
  await adapter.search(QUERY, { limit: 3 });
  const body = bodyOf(service.calls[0]);
  assert.deepEqual(Object.keys(body).sort(), ["limit", "query"]);
  assert.equal(body.query, QUERY);
});

test("a non-2xx search fails typed and never echoes the remote body, token or query", async () => {
  const service = serviceFetch(
    () =>
      new Response(`upstream error ${REMOTE_BODY} ${TOKEN} ${QUERY}`, {
        status: 503,
        headers: { "content-type": "text/plain" },
      }),
  );
  const adapter = live({ fetch: service.fetch });
  await assert.rejects(
    adapter.search(QUERY),
    (error: unknown) => {
      assert.ok(error instanceof ResearchHttpError);
      assert.equal(error.status, 503);
      assert.equal(error.message.includes(REMOTE_BODY), false);
      assert.equal(error.message.includes(TOKEN), false);
      assert.equal(error.message.includes(QUERY), false);
      return true;
    },
  );
  assert.equal(service.calls.length, 1);
});

test("a 401 authentication refusal is typed, does not retry and leaks nothing", async () => {
  const service = serviceFetch(
    () =>
      new Response(`unauthorized ${REMOTE_BODY} ${TOKEN}`, {
        status: 401,
        headers: { "content-type": "text/plain" },
      }),
  );
  const adapter = live({ fetch: service.fetch });
  await assert.rejects(
    adapter.search(QUERY),
    (error: unknown) => {
      assert.ok(error instanceof ResearchHttpError);
      assert.equal(error.status, 401);
      assert.equal(error.message.includes(REMOTE_BODY), false);
      assert.equal(error.message.includes(TOKEN), false);
      assert.equal(error.message.includes(QUERY), false);
      return true;
    },
  );
  assert.equal(service.calls.length, 1);
});

test("the search limit is capped at the adapter maximum", async () => {
  const service = serviceFetch(
    () => new Response(JSON.stringify({ hits: [] }), { status: 200 }),
  );
  const adapter = live({ fetch: service.fetch });
  await adapter.search(QUERY, { limit: 500 });
  assert.equal(bodyOf(service.calls[0]).limit, 20);
});

test("a network failure is a typed refusal with the token and query redacted", async () => {
  const service = serviceFetch(() => {
    throw new Error(`transport failed for ${QUERY} with ${TOKEN}`);
  });
  const adapter = live({ fetch: service.fetch });
  await assert.rejects(
    adapter.search(QUERY),
    (error: unknown) => {
      assert.ok(error instanceof ResearchHttpError);
      assert.equal(error.status, undefined);
      assert.equal(error.message.includes(TOKEN), false);
      assert.equal(error.message.includes(QUERY), false);
      return true;
    },
  );
});

test("a timeout aborts the request and is a typed timeout error", async () => {
  const service = serviceFetch(
    (_url, init) =>
      new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener("abort", () => {
          reject(new DOMException("aborted", "AbortError"));
        });
      }),
  );
  const adapter = live({ fetch: service.fetch, timeoutMs: 20 });
  await assert.rejects(
    adapter.search(QUERY),
    (error: unknown) => error instanceof ResearchTimeoutError,
  );
  assert.equal(service.calls.length, 1);
  assert.equal(service.calls[0]?.init?.signal?.aborted, true);
});

test("malformed JSON and malformed records fail closed with a parse error", async () => {
  const malformedJson = serviceFetch(
    () => new Response(`{"hits": [${REMOTE_BODY}]`, { status: 200 }),
  );
  await assert.rejects(
    live({ fetch: malformedJson.fetch }).search(QUERY),
    (error: unknown) => {
      assert.ok(error instanceof ResearchParseError);
      assert.equal(error.message.includes(REMOTE_BODY), false);
      return true;
    },
  );

  for (const hit of [
    { ...CANDIDATE, id: "" },
    { ...CANDIDATE, url: "" },
    { ...CANDIDATE, url: "javascript:alert(1)" },
    { ...CANDIDATE, id: "sd-709-5", url: "https://127.0.0.1/private" },
    { ...CANDIDATE, id: "sd-709-3", url: "https://example.org/3", title: 42 },
    { ...CANDIDATE, id: "sd-709-4", url: "https://example.org/4", kind: "not-a-kind" },
  ]) {
    const service = serviceFetch(
      () => new Response(JSON.stringify({ hits: [hit] }), { status: 200 }),
    );
    await assert.rejects(live({ fetch: service.fetch }).search(QUERY), ResearchParseError);
  }
});

test("a fetched hit without content is refused rather than returned as a source", async () => {
  const service = serviceFetch((url) => {
    const body = url.pathname.endsWith(SEARCH_PATH)
      ? SEARCH_BODY
      : { hit: { ...FETCH_BODY.hit, content: "" } };
    return new Response(JSON.stringify(body), { status: 200 });
  });
  const adapter = live({ fetch: service.fetch });
  const [candidate] = await adapter.search(QUERY);
  await assert.rejects(adapter.fetch(candidate!), ResearchParseError);
});

test("the live adapter fetches by id through the configured endpoint, never the candidate URL", async () => {
  const service = serviceFetch();
  const adapter = live({ fetch: service.fetch });
  const [candidate] = await adapter.search(QUERY);
  const hostile = { ...candidate!, url: "https://evil.example/arbitrary" };
  await adapter.fetch(hostile);
  const fetchCall = service.calls[1];
  assert.ok(fetchCall);
  assert.equal(fetchCall.url.origin + fetchCall.url.pathname, `${ENDPOINT}${FETCH_PATH}`);
  assert.equal(fetchCall.url.href.includes("evil.example"), false);
  assert.deepEqual(bodyOf(fetchCall), { id: CANDIDATE.id });
});

test("a fetch response without an echoed id remains accepted", async () => {
  const service = serviceFetchWithId();
  const adapter = live({ fetch: service.fetch });
  const [candidate] = await adapter.search(QUERY);
  const fetched = await adapter.fetch(candidate!);
  assert.equal(fetched.content, CONTENT);
  assert.equal(fetched.url, CANDIDATE.url);
});

test("a fetch response with the requested candidate id is accepted", async () => {
  const service = serviceFetchWithId(CANDIDATE.id);
  const adapter = live({ fetch: service.fetch });
  const [candidate] = await adapter.search(QUERY);
  const fetched = await adapter.fetch(candidate!);
  assert.equal(fetched.content, CONTENT);
  assert.equal(fetched.url, CANDIDATE.url);
});

test("a fetch response with a different id is refused as a parse error", async () => {
  const service = serviceFetchWithId("sd-709-different");
  const adapter = live({ fetch: service.fetch });
  const [candidate] = await adapter.search(QUERY);
  await assert.rejects(adapter.fetch(candidate!), ResearchParseError);
});

test("the live adapter refuses redirects instead of following them", async () => {
  const service = serviceFetch(
    () =>
      new Response(null, {
        status: 302,
        headers: { location: "https://evil.example/redirected" },
      }),
  );
  const adapter = live({ fetch: service.fetch });
  await assert.rejects(
    adapter.search(QUERY),
    (error: unknown) => {
      assert.ok(error instanceof ResearchHttpError);
      assert.equal(error.status, 302);
      assert.equal(error.message.includes("evil.example"), false);
      return true;
    },
  );
  assert.equal(service.calls.length, 1);
  assert.equal(service.calls[0]?.init?.redirect, "manual");
});

test("the live adapter refuses non-HTTPS, local, private and credential-bearing endpoints", () => {
  for (const endpoint of [
    "http://research.sciencediscovery.test",
    "https://localhost",
    "https://127.0.0.1",
    "https://10.0.0.1",
    "https://172.16.0.1",
    "https://192.168.1.1",
    "https://169.254.169.254",
    "https://[::1]",
    "file:///etc/passwd",
    "data:text/plain,hello",
    "https://user:pass@research.sciencediscovery.test",
    "https://research.sciencediscovery.test/v1?token=leak",
  ]) {
    assert.throws(
      () => live({ endpoint }),
      ResearchConfigError,
      `expected ${endpoint} to be refused`,
    );
  }
});

for (const [range, endpoint] of [
  ["::/96", "https://[::127.0.0.1]"],
  ["64:ff9b::/96", "https://[64:ff9b::127.0.0.1]"],
  ["64:ff9b:1::/48", "https://[64:ff9b:1::7f00:1]"],
  ["2002::/16", "https://[2002:7f00:1::]"],
  ["2001::/32", "https://[2001:0:4136:e378:8000:63bf:3fff:fdd2]"],
  ["fec0::/10", "https://[fec0::1]"],
] as const) {
  test(`the live adapter refuses the ${range} IPv6 literal before any fetch`, () => {
    const service = serviceFetch();
    assert.throws(
      () => live({ endpoint, fetch: service.fetch }),
      ResearchConfigError,
      `expected ${endpoint} to be refused`,
    );
    assert.equal(service.calls.length, 0);
  });
}

test("a public IPv6 endpoint still reaches the injected fetch", async () => {
  const service = serviceFetch();
  const adapter = live({
    endpoint: "https://[2606:4700:4700::1111]",
    fetch: service.fetch,
  });
  const hits = await adapter.search(QUERY);
  assert.deepEqual(hits, [CANDIDATE]);
  assert.equal(service.calls.length, 1);
});

test("a response larger than the configured bound is refused", async () => {
  const service = serviceFetch(
    () => new Response(JSON.stringify(SEARCH_BODY), { status: 200 }),
  );
  const adapter = live({ fetch: service.fetch, maxResponseBytes: 16 });
  await assert.rejects(
    adapter.search(QUERY),
    (error: unknown) => error instanceof ResearchHttpError,
  );
});

test("a response stream failure is a typed, redacted HTTP refusal", async () => {
  const failed = new ReadableStream<Uint8Array>({
    start(controller) {
      controller.error(new Error(`stream ${TOKEN} ${QUERY}`));
    },
  });
  const service = serviceFetch(() => new Response(failed, { status: 200 }));
  const adapter = live({ fetch: service.fetch });
  await assert.rejects(
    adapter.search(QUERY),
    (error: unknown) => {
      assert.ok(error instanceof ResearchHttpError);
      assert.equal(error.status, 200);
      assert.equal(error.message.includes(TOKEN), false);
      assert.equal(error.message.includes(QUERY), false);
      return true;
    },
  );
});

test("search provenance round-trips through acquireSource and the injected clock wins", async () => {
  const service = serviceFetch();
  const adapter = live({ fetch: service.fetch, now: () => "1999-01-01T00:00:00.000Z" });
  const result = await acquireSource({
    claim: CLAIM,
    adapter,
    query: QUERY,
    cutoff: "2024-12-31",
    now: () => NOW,
  });
  assert.equal(result.claim.status, "verified");
  assert.equal(result.span, "The readout is quantitative and reproducible across runs.");
  assert.equal(result.fetched.retrieved_at, NOW);
  assert.equal(result.fetched.content_hash, hashContent(CONTENT));
  assert.equal(result.fetched.url, CANDIDATE.url);
  assert.equal(result.candidate.url, CANDIDATE.url);
  assert.equal(result.source.url, CANDIDATE.url);
  assert.equal(result.source.accessed_at, NOW);
  assert.equal(result.source.snapshot_hash, hashContent(CONTENT));
});
