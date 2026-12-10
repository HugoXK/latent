import { readFileSync, readdirSync } from "node:fs";
import { extname, join } from "node:path";
import { hashContent } from "@latent/core";
import type {
  FetchedSource,
  SourceAdapter,
  SourceCandidate,
  SourceSearchOptions,
} from "@latent/core";

/**
 * One committed fixture. `query` is matched against the search text by whole
 * words; `content` is the exact text a span is drawn from. Nothing here touches
 * the network, so CI can exercise the acquisition path without a live adapter.
 */
export interface FixtureSourceDocument {
  query: string;
  candidate: SourceCandidate;
  content: string;
  license?: string | null;
  retrieved_at?: string;
}

/** A fixture directory or file that does not describe a source. */
export class SourceAdapterConfigError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "SourceAdapterConfigError";
  }
}

function words(text: string): Set<string> {
  return new Set(
    (text.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? []).filter(
      (token) => token.length >= 3,
    ),
  );
}

function assertDocument(value: unknown, at: string): FixtureSourceDocument {
  if (typeof value !== "object" || value === null) {
    throw new SourceAdapterConfigError(`${at}: expected an object`);
  }
  const doc = value as Partial<FixtureSourceDocument>;
  if (typeof doc.query !== "string") {
    throw new SourceAdapterConfigError(`${at}: query must be a string`);
  }
  if (typeof doc.content !== "string") {
    throw new SourceAdapterConfigError(`${at}: content must be a string`);
  }
  const candidate = doc.candidate as Partial<SourceCandidate> | undefined;
  if (
    !candidate ||
    typeof candidate.id !== "string" ||
    typeof candidate.url !== "string" ||
    typeof candidate.title !== "string" ||
    typeof candidate.kind !== "string" ||
    !(typeof candidate.published_at === "string" || candidate.published_at === null)
  ) {
    throw new SourceAdapterConfigError(`${at}: candidate is incomplete`);
  }
  return {
    query: doc.query,
    candidate: candidate as SourceCandidate,
    content: doc.content,
    license: doc.license ?? null,
    retrieved_at: doc.retrieved_at,
  };
}

/**
 * A deterministic, offline source adapter. It is not a search engine: it
 * answers only the queries its fixtures describe, and it fails when a candidate
 * is fetched that it did not return.
 */
export class FixtureSourceAdapter implements SourceAdapter {
  readonly id = "fixture";
  readonly #documents: FixtureSourceDocument[];
  readonly #now: () => string;

  constructor(
    documents: readonly FixtureSourceDocument[],
    options: { now?: () => string } = {},
  ) {
    this.#documents = documents.map((document, index) =>
      assertDocument(document, `fixture[${index}]`),
    );
    this.#now = options.now ?? (() => new Date().toISOString());
  }

  async search(
    query: string,
    options: SourceSearchOptions = {},
  ): Promise<SourceCandidate[]> {
    const wanted = words(query);
    const limit = options.limit ?? 5;
    return this.#documents
      .filter((document) => {
        if (document.query.trim() === "") return true;
        const fixtureWords = words(document.query);
        if (fixtureWords.size === 0) return true;
        for (const token of fixtureWords) if (!wanted.has(token)) return false;
        return true;
      })
      .slice(0, limit)
      .map((document) => document.candidate);
  }

  async fetch(
    candidate: SourceCandidate,
    options: { now?: string } = {},
  ): Promise<FetchedSource> {
    const document = this.#documents.find(
      (item) => item.candidate.id === candidate.id,
    );
    if (!document) {
      throw new Error(
        `fixture adapter has no content for candidate ${candidate.id}`,
      );
    }
    return {
      candidate: document.candidate,
      content: document.content,
      url: document.candidate.url,
      title: document.candidate.title,
      published_at: document.candidate.published_at,
      retrieved_at:
        options.now ?? document.retrieved_at ?? this.#now(),
      license: document.license ?? null,
      content_hash: hashContent(document.content),
    };
  }
}

/** Read every `*.json` fixture in a directory, in file-name order. */
export function loadFixtureSourceAdapter(
  dir: string,
  options: { now?: () => string } = {},
): FixtureSourceAdapter {
  let entries: string[];
  try {
    entries = readdirSync(dir)
      .filter((entry) => extname(entry) === ".json")
      .sort();
  } catch (error) {
    throw new SourceAdapterConfigError(
      `cannot read fixture directory ${dir}: ${
        error instanceof Error ? error.message : String(error)
      }`,
    );
  }
  if (entries.length === 0) {
    throw new SourceAdapterConfigError(`no *.json fixtures in ${dir}`);
  }
  const documents = entries.map((entry) => {
    const path = join(dir, entry);
    let raw: unknown;
    try {
      raw = JSON.parse(readFileSync(path, "utf8")) as unknown;
    } catch (error) {
      throw new SourceAdapterConfigError(
        `${path}: ${
          error instanceof Error ? error.message : String(error)
        }`,
      );
    }
    return assertDocument(raw, path);
  });
  return new FixtureSourceAdapter(documents, options);
}
