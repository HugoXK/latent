import test from "node:test";
import assert from "node:assert/strict";
import {
  CrossrefSourceAdapter,
} from "../src/index.js";
import { acquireSource } from "@latent/core";
import type { Claim } from "@latent/core";

const SEARCH_BODY = {
  message: {
    items: [
      {
        DOI: "10.1234/abc",
        URL: "https://doi.org/10.1234/abc",
        title: ["A quantitative readout for the assay"],
        "published-print": { "date-parts": [[2020, 3, 1]] },
      },
      {
        DOI: "10.1234/no-url",
        title: ["No URL is minted"],
        issued: { "date-parts": [[2019]] },
      },
    ],
  },
};

const FETCH_BODY = {
  message: {
    DOI: "10.1234/abc",
    URL: "https://doi.org/10.1234/abc",
    title: ["A quantitative readout for the assay"],
    abstract:
      "<jats:p>The readout is quantitative and reproducible across runs.</jats:p>",
    license: [{ URL: "https://creativecommons.org/licenses/by/4.0/" }],
    "published-print": { "date-parts": [[2020, 3, 1]] },
  },
};

function recordedFetch(options: {
  search?: unknown;
  fetch?: unknown;
  searchStatus?: number;
  fetchStatus?: number;
  fail?: boolean;
} = {}): typeof fetch {
  return (async (input: string | URL | Request) => {
    if (options.fail) throw new Error("network is unreachable");
    const url = String(input);
    const isSearch = url.includes("/works?");
    const status = isSearch ? options.searchStatus ?? 200 : options.fetchStatus ?? 200;
    const body = isSearch ? options.search ?? SEARCH_BODY : options.fetch ?? FETCH_BODY;
    return new Response(JSON.stringify(body), {
      status,
      headers: { "content-type": "application/json" },
    });
  }) as typeof fetch;
}

test("search parses a recorded Crossref response without minting a URL", async () => {
  const adapter = new CrossrefSourceAdapter({
    fetch: recordedFetch(),
    now: () => "2025-01-01T00:00:00.000Z",
  });
  const results = await adapter.search("readout", { limit: 2 });
  assert.equal(results.length, 2);
  assert.equal(results[0]!.id, "10.1234/abc");
  assert.equal(results[0]!.url, "https://doi.org/10.1234/abc");
  assert.equal(results[0]!.published_at, "2020-03-01");
  assert.equal(results[1]!.url, "");
  // Crossref gave only a year. Padding it to January 1 would state a day the
  // record never stated, and the cutoff check would then trust that day.
  assert.equal(results[1]!.published_at, "2019");
});

test("a month-precision date keeps its month instead of minting a day", async () => {
  const monthOnly = {
    message: {
      items: [
        {
          DOI: "10.1234/month-only",
          URL: "https://doi.org/10.1234/month-only",
          title: ["A record reported to the month"],
          "published-print": { "date-parts": [[2019, 6]] },
        },
      ],
    },
  };
  const adapter = new CrossrefSourceAdapter({
    fetch: recordedFetch({ search: monthOnly }),
  });
  const [candidate] = await adapter.search("readout");
  assert.equal(candidate!.published_at, "2019-06");
});

test("a year-only record is refused by a mid-year cutoff (#573)", async () => {
  // R1's injection: issued.date-parts [[2019]] used to become 2019-01-01, so a
  // 2019-06-01 cutoff accepted a paper that may have been published in December.
  const yearOnly = {
    message: {
      items: [
        {
          DOI: "10.1234/year-only",
          URL: "https://doi.org/10.1234/year-only",
          title: ["A record reported to the year only"],
          issued: { "date-parts": [[2019]] },
        },
      ],
    },
  };
  const adapter = new CrossrefSourceAdapter({
    fetch: recordedFetch({ search: yearOnly }),
  });
  const [candidate] = await adapter.search("readout");
  assert.equal(candidate!.published_at, "2019");
  const claim: Claim = {
    id: "clm_cross0003",
    text: "The readout is quantitative.",
    status: "inferred",
    confidence: 0.6,
    confidence_basis: "B",
    sources: [],
  };
  await assert.rejects(
    acquireSource({ claim, adapter, query: "readout", cutoff: "2019-06-01" }),
    (error: unknown) =>
      typeof error === "object" &&
      error !== null &&
      (error as { code?: string }).code === "SOURCE_AFTER_CUTOFF",
  );
  // A cutoff at the end of the year is provable from a year-only date.
  const yearOnlyFetch = {
    message: {
      DOI: "10.1234/year-only",
      URL: "https://doi.org/10.1234/year-only",
      title: ["A record reported to the year only"],
      abstract: "<jats:p>The readout is quantitative and reproducible.</jats:p>",
      issued: { "date-parts": [[2019]] },
    },
  };
  const sameYear = new CrossrefSourceAdapter({
    fetch: recordedFetch({ search: yearOnly, fetch: yearOnlyFetch }),
  });
  const fetched = await acquireSource({
    claim,
    adapter: sameYear,
    query: "readout",
    cutoff: "2020-01-01",
  });
  assert.equal(fetched.claim.status, "verified");
  assert.equal(fetched.source.published_at, "2019");
});

test("a non-2xx search fails closed", async () => {
  const adapter = new CrossrefSourceAdapter({
    fetch: recordedFetch({ searchStatus: 503 }),
  });
  await assert.rejects(adapter.search("readout"), /503/);
});

test("a network failure fails closed", async () => {
  const adapter = new CrossrefSourceAdapter({ fetch: recordedFetch({ fail: true }) });
  await assert.rejects(adapter.search("readout"), /unreachable/);
});

test("fetch strips JATS markup and records the licence", async () => {
  const adapter = new CrossrefSourceAdapter({
    fetch: recordedFetch(),
    now: () => "2025-01-01T00:00:00.000Z",
  });
  const [candidate] = await adapter.search("readout");
  const fetched = await adapter.fetch(candidate!);
  assert.equal(
    fetched.content,
    "The readout is quantitative and reproducible across runs.",
  );
  assert.equal(fetched.license, "https://creativecommons.org/licenses/by/4.0/");
  assert.equal(fetched.retrieved_at, "2025-01-01T00:00:00.000Z");
});

test("the adapter promotes a claim only through the ledger's own rule", async () => {
  const adapter = new CrossrefSourceAdapter({ fetch: recordedFetch() });
  const claim: Claim = {
    id: "clm_cross0001",
    text: "The readout is quantitative.",
    status: "inferred",
    confidence: 0.6,
    confidence_basis: "B",
    sources: [],
  };
  const result = await acquireSource({
    claim,
    adapter,
    query: "readout",
    cutoff: "2021-01-01",
  });
  assert.equal(result.claim.status, "verified");
  assert.equal(result.attach.promotion.outcome, "verified");
  assert.match(result.span ?? "", /quantitative and reproducible/);
  assert.equal(result.source.url, "https://doi.org/10.1234/abc");
});

test("a deposit timestamp is not a publication date, so a cutoff refuses it", async () => {
  const depositOnly = {
    message: {
      items: [
        {
          DOI: "10.1234/deposit-only",
          URL: "https://doi.org/10.1234/deposit-only",
          title: ["A paper that states no publication date"],
          created: { "date-parts": [[2024, 5, 2]] },
        },
      ],
    },
  };
  const adapter = new CrossrefSourceAdapter({
    fetch: recordedFetch({ search: depositOnly }),
  });
  const [candidate] = await adapter.search("readout");
  assert.equal(candidate!.published_at, null);
  const claim: Claim = {
    id: "clm_cross0002",
    text: "The readout is quantitative.",
    status: "inferred",
    confidence: 0.6,
    confidence_basis: "B",
    sources: [],
  };
  await assert.rejects(
    acquireSource({ claim, adapter, query: "readout", cutoff: "2021-01-01" }),
    (error: unknown) =>
      typeof error === "object" &&
      error !== null &&
      (error as { code?: string }).code === "SOURCE_AFTER_CUTOFF",
  );
});
