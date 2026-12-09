import { hashContent } from "@latent/core";
import type {
  FetchedSource,
  SourceAdapter,
  SourceCandidate,
  SourceSearchOptions,
} from "@latent/core";

/**
 * A live adapter over the Crossref REST API (#573). It is opt-in: nothing in
 * this package calls it unless a caller constructs it. It fails closed — a
 * non-2xx response, a network error or a parse error is thrown, never turned
 * into a source. CI uses an injected `fetch` with a recorded response.
 */

interface CrossrefDate {
  "date-parts"?: Array<Array<number | string | null>>;
}

interface CrossrefItem {
  DOI?: string;
  URL?: string;
  title?: string[];
  abstract?: string;
  license?: Array<{ URL?: string }>;
  "published-print"?: CrossrefDate;
  "published-online"?: CrossrefDate;
  issued?: CrossrefDate;
}

interface CrossrefResponse {
  message?: {
    items?: CrossrefItem[];
    [key: string]: unknown;
  };
}

export interface CrossrefSourceAdapterOptions {
  /** Injected for tests so a recorded response needs no network. */
  fetch?: typeof fetch;
  now?: () => string;
  /** Crossref's polite pool: a contact address, never a secret. */
  mailto?: string;
}

/**
 * Format a Crossref `date-parts` entry as an ISO 8601 date, keeping exactly the
 * precision Crossref reported. A record that gives only a year must stay
 * `2019`: filling in `01-01` would state a day the source never stated and
 * would let the cutoff check trust a date nobody published (#573).
 */
function dateParts(date: CrossrefDate | undefined): string | null {
  const parts = date?.["date-parts"]?.[0];
  if (!parts || parts.length === 0) return null;
  const year = Number(parts[0]);
  if (!Number.isInteger(year)) return null;
  const pad = (value: number) => String(value).padStart(2, "0");
  const at = (index: number): number | null => {
    const raw = parts[index];
    if (raw === null || raw === undefined || raw === "") return null;
    const value = Number(raw);
    return Number.isInteger(value) ? value : null;
  };
  const month = at(1);
  if (month === null || month < 1 || month > 12) return String(year);
  const day = at(2);
  if (day === null || day < 1 || day > 31) return `${year}-${pad(month)}`;
  return `${year}-${pad(month)}-${pad(day)}`;
}

/**
 * A publication date, and only a publication date. Crossref's `created` is the
 * DOI deposit timestamp, which is not when the record was published, so it is
 * deliberately absent here: an unknown publication date must stay unknown and
 * be refused by a cutoff (see `publishedOnOrBefore`).
 */
function publishedAt(item: CrossrefItem): string | null {
  return (
    dateParts(item["published-print"]) ??
    dateParts(item["published-online"]) ??
    dateParts(item.issued)
  );
}

function asText(value: string | undefined): string {
  if (typeof value !== "string") return "";
  return value
    .replace(/<[^>]+>/g, " ")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&amp;/g, "&")
    .replace(/\s+/g, " ")
    .trim();
}

function toCandidate(item: CrossrefItem): SourceCandidate | null {
  const doi = typeof item.DOI === "string" ? item.DOI : "";
  const id = doi !== "" ? doi : typeof item.URL === "string" ? item.URL : "";
  if (id === "") return null;
  return {
    id,
    url: typeof item.URL === "string" ? item.URL : "",
    title: item.title?.[0] ?? "",
    kind: "paper",
    published_at: publishedAt(item),
  };
}

export class CrossrefSourceAdapter implements SourceAdapter {
  readonly id = "crossref";
  readonly #fetch: typeof fetch;
  readonly #now: () => string;
  readonly #mailto: string | undefined;

  constructor(options: CrossrefSourceAdapterOptions = {}) {
    this.#fetch = options.fetch ?? globalThis.fetch;
    this.#now = options.now ?? (() => new Date().toISOString());
    this.#mailto = options.mailto?.trim() || undefined;
  }

  async search(
    query: string,
    options: SourceSearchOptions = {},
  ): Promise<SourceCandidate[]> {
    const url = new URL("https://api.crossref.org/works");
    url.searchParams.set("query", query);
    url.searchParams.set("rows", String(options.limit ?? 5));
    if (options.cutoff) {
      url.searchParams.set("filter", `until-pub-date:${options.cutoff.slice(0, 10)}`);
    }
    if (this.#mailto) url.searchParams.set("mailto", this.#mailto);

    const response = await this.#fetch(url.toString(), {
      headers: { Accept: "application/json" },
    });
    if (!response.ok) {
      throw new Error(`crossref search returned ${response.status}`);
    }
    const body = (await response.json()) as CrossrefResponse;
    const items = body.message?.items;
    if (!Array.isArray(items)) return [];
    return items
      .map((item) => toCandidate(item))
      .filter((candidate): candidate is SourceCandidate => candidate !== null);
  }

  async fetch(
    candidate: SourceCandidate,
    options: { now?: string } = {},
  ): Promise<FetchedSource> {
    const doi = candidate.id;
    if (doi.trim() === "") {
      throw new Error("crossref candidate has no DOI to fetch");
    }
    const url = new URL(`https://api.crossref.org/works/${encodeURIComponent(doi)}`);
    if (this.#mailto) url.searchParams.set("mailto", this.#mailto);

    const response = await this.#fetch(url.toString(), {
      headers: { Accept: "application/json" },
    });
    if (!response.ok) {
      throw new Error(`crossref fetch returned ${response.status}`);
    }
    const body = (await response.json()) as { message?: CrossrefItem };
    const item = body.message;
    if (!item || typeof item !== "object") {
      throw new Error("crossref fetch returned no message");
    }

    const content = asText(item.abstract);
    return {
      candidate,
      content,
      url: candidate.url || (typeof item.URL === "string" ? item.URL : ""),
      title: item.title?.[0] ?? candidate.title,
      published_at: publishedAt(item) ?? candidate.published_at,
      retrieved_at: options.now ?? this.#now(),
      license: item.license?.[0]?.URL ?? null,
      content_hash: hashContent(content),
    };
  }
}
