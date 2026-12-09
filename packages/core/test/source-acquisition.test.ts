import test from "node:test";
import assert from "node:assert/strict";
import {
  SourceAcquisitionError,
  acquireSource,
  extractSupportingSpan,
  hashContent,
  publishedOnOrBefore,
} from "../src/index.js";
import type {
  Claim,
  FetchedSource,
  SourceAdapter,
  SourceCandidate,
  SourceSearchOptions,
} from "../src/index.js";

const CANDIDATE: SourceCandidate = {
  id: "candidate-1",
  url: "https://example.org/source-1",
  title: "Example source",
  kind: "paper",
  published_at: "2020-01-01",
};

function claim(overrides: Partial<Claim> = {}): Claim {
  return {
    id: "clm_acq00001",
    text: "The readout is quantitative.",
    status: "inferred",
    confidence: 0.5,
    confidence_basis: "B",
    sources: [],
    ...overrides,
  };
}

function adapter(options: {
  candidates?: SourceCandidate[];
  content?: string;
  contentHash?: string;
  license?: string | null;
  publishedAt?: string | null;
  searchError?: Error;
  fetchError?: Error;
} = {}): SourceAdapter {
  const content = options.content ?? "The readout is quantitative and reproducible.";
  return {
    id: "stub",
    async search(
      _query: string,
      _options?: SourceSearchOptions,
    ): Promise<SourceCandidate[]> {
      if (options.searchError) throw options.searchError;
      return options.candidates ?? [CANDIDATE];
    },
    async fetch(candidate: SourceCandidate): Promise<FetchedSource> {
      if (options.fetchError) throw options.fetchError;
      return {
        candidate,
        content,
        url: candidate.url,
        title: candidate.title,
        published_at:
          options.publishedAt === undefined
            ? candidate.published_at
            : options.publishedAt,
        retrieved_at: "2024-01-01T00:00:00.000Z",
        license: options.license ?? "CC-BY-4.0",
        content_hash: options.contentHash ?? hashContent(content),
      };
    },
  };
}

test("a supporting span verifies the claim and binds the snapshot", async () => {
  const result = await acquireSource({
    claim: claim(),
    adapter: adapter(),
    query: "readout",
  });
  assert.equal(result.span, "The readout is quantitative and reproducible.");
  assert.equal(result.claim.status, "verified");
  assert.equal(result.attach.promotion.outcome, "verified");
  assert.equal(result.source.snapshot_hash, result.snapshot.hash);
  assert.equal(result.source.license, "CC-BY-4.0");
  assert.equal(result.source.published_at, "2020-01-01");
  assert.equal(result.source.accessed_at, "2024-01-01T00:00:00.000Z");
});

test("a grade-C claim keeps its status: the span is stored but does not promote", async () => {
  const result = await acquireSource({
    claim: claim({ confidence_basis: "C" }),
    adapter: adapter(),
    query: "readout",
  });
  assert.equal(result.span, "The readout is quantitative and reproducible.");
  assert.equal(result.claim.status, "inferred");
  assert.equal(result.attach.promotion.outcome, "unchanged");
  assert.match(result.attach.promotion.reason, /C_CANNOT_BE_VERIFIED/);
});

test("content that does not support the claim leaves it inferred with no span", async () => {
  const result = await acquireSource({
    claim: claim(),
    adapter: adapter({ content: "The weather was mild and the sea was calm." }),
    query: "readout",
  });
  assert.equal(result.span, null);
  assert.equal(result.claim.status, "inferred");
  assert.equal(result.source.span, null);
  assert.equal(result.source.snapshot_hash, result.snapshot.hash);
});

test("a source published after the cutoff is refused and nothing is attached", async () => {
  await assert.rejects(
    acquireSource({
      claim: claim(),
      adapter: adapter({ publishedAt: "2024-01-01" }),
      query: "readout",
      cutoff: "2023-01-01",
    }),
    (error: unknown) =>
      error instanceof SourceAcquisitionError &&
      error.code === "SOURCE_AFTER_CUTOFF",
  );
});

test("an unknown publication date cannot pass a cutoff", async () => {
  await assert.rejects(
    acquireSource({
      claim: claim(),
      adapter: adapter({ publishedAt: null }),
      query: "readout",
      cutoff: "2023-01-01",
    }),
    (error: unknown) =>
      error instanceof SourceAcquisitionError &&
      error.code === "SOURCE_AFTER_CUTOFF",
  );
  assert.equal(publishedOnOrBefore(null, null), true);
  assert.equal(publishedOnOrBefore("2020-01-01", null), true);
  assert.equal(publishedOnOrBefore("2020-01-01", "2020-01-01"), true);
});

test("a year-only date is judged by the latest day it can denote (#573)", () => {
  // Crossref reports many records to the year only: "2019" means somewhere in
  // 2019, not 2019-01-01. Padding it to January 1 would let the record clear a
  // mid-year cutoff it cannot prove it predates, and would write a date the
  // source never stated.
  assert.equal(publishedOnOrBefore("2019", "2019-06-01"), false);
  assert.equal(publishedOnOrBefore("2019", "2020-01-01"), true);
  assert.equal(publishedOnOrBefore("2019-06", "2019-06-01"), false);
  assert.equal(publishedOnOrBefore("2019-05", "2019-06-01"), true);
  assert.equal(publishedOnOrBefore("2019-12", "2019-12-31"), true);
  assert.equal(publishedOnOrBefore("2019-12", "2019-12-01"), false);
});

test("a year-only candidate is refused by a mid-year cutoff, not accepted", async () => {
  await assert.rejects(
    acquireSource({
      claim: claim(),
      adapter: adapter({
        candidates: [{ ...CANDIDATE, published_at: "2019" }],
        publishedAt: "2019",
      }),
      query: "readout",
      cutoff: "2019-06-01",
    }),
    (error: unknown) =>
      error instanceof SourceAcquisitionError &&
      error.code === "SOURCE_AFTER_CUTOFF",
  );
});

test("an empty search is SOURCE_NOT_FOUND", async () => {
  await assert.rejects(
    acquireSource({
      claim: claim(),
      adapter: adapter({ candidates: [] }),
      query: "readout",
    }),
    (error: unknown) =>
      error instanceof SourceAcquisitionError &&
      error.code === "SOURCE_NOT_FOUND",
  );
});

test("a hash the adapter cannot explain is refused", async () => {
  await assert.rejects(
    acquireSource({
      claim: claim(),
      adapter: adapter({ contentHash: "0".repeat(64) }),
      query: "readout",
    }),
    (error: unknown) =>
      error instanceof SourceAcquisitionError &&
      error.code === "SOURCE_HASH_MISMATCH",
  );
});

test("a network failure is SOURCE_ADAPTER_FAILED, never a fabricated source", async () => {
  await assert.rejects(
    acquireSource({
      claim: claim(),
      adapter: adapter({ searchError: new Error("socket closed") }),
      query: "readout",
    }),
    (error: unknown) =>
      error instanceof SourceAcquisitionError &&
      error.code === "SOURCE_ADAPTER_FAILED",
  );
  await assert.rejects(
    acquireSource({
      claim: claim(),
      adapter: adapter({ fetchError: new Error("timeout") }),
      query: "readout",
    }),
    (error: unknown) =>
      error instanceof SourceAcquisitionError &&
      error.code === "SOURCE_ADAPTER_FAILED",
  );
});

test("extractSupportingSpan keeps a verbatim window when a sentence is long", () => {
  const longSentence = `The readout is quantitative ${"and reproducible ".repeat(20)}in every run.`;
  assert.ok(longSentence.length > 120);
  const span = extractSupportingSpan(longSentence, "The readout is quantitative.", {
    maxLength: 120,
  });
  assert.ok(span !== null);
  assert.ok(span.length <= 120);
  assert.ok(span.includes("readout"));
  assert.ok(longSentence.includes(span as string));
});
