import { BlockList, isIP } from "node:net";
import { hashContent } from "@latent/core";
import type {
  FetchedSource,
  SourceAdapter,
  SourceCandidate,
  SourceKind,
  SourceSearchOptions,
} from "@latent/core";
import { FixtureSourceAdapter } from "./fixture-source.js";
import type { FixtureSourceDocument } from "./fixture-source.js";

/**
 * ScienceDiscovery acquisition (#709). It implements the existing
 * `SourceAdapter` port, not the conceptual `ResearchTools` port: literature
 * acquisition only, no sandbox or `run`.
 *
 * The fixture adapter is the default and makes no network call. The live
 * adapter is opt-in with `LATENT_RESEARCH_LIVE=1` exactly and is library-only;
 * no CLI or API route constructs it. Any other value refuses before a fetch.
 */

const SEARCH_PATH = "v1/literature/search";
const FETCH_PATH = "v1/literature/fetch";
const DEFAULT_LIMIT = 5;
const MAX_LIMIT = 20;
const DEFAULT_TIMEOUT_MS = 10_000;
const DEFAULT_MAX_RESPONSE_BYTES = 2_000_000;

const SOURCE_KINDS: ReadonlySet<string> = new Set<SourceKind>([
  "paper",
  "registry",
  "wiki",
  "dataset",
  "web",
  "expert",
  "experiment",
]);

/**
 * Addresses the live endpoint may never name. The endpoint is operator-
 * configured, but a literal loopback, private, link-local, multicast or
 * unspecified address is refused here rather than handed to fetch. IPv6
 * transition and special-use forms that can embed a private IPv4 address
 * (IPv4-compatible, well-known and local-use NAT64, 6to4, Teredo, site-local)
 * are refused too. DNS resolution of an allowlisted public hostname remains
 * the configured trust.
 */
const PRIVATE_ADDRESSES = new BlockList();
for (const [network, prefix] of [
  ["0.0.0.0", 8],
  ["10.0.0.0", 8],
  ["100.64.0.0", 10],
  ["127.0.0.0", 8],
  ["169.254.0.0", 16],
  ["172.16.0.0", 12],
  ["192.0.0.0", 24],
  ["192.0.2.0", 24],
  ["192.88.99.0", 24],
  ["192.168.0.0", 16],
  ["198.18.0.0", 15],
  ["198.51.100.0", 24],
  ["203.0.113.0", 24],
  ["224.0.0.0", 4],
  ["240.0.0.0", 4],
  ["255.255.255.255", 32],
] as const) {
  PRIVATE_ADDRESSES.addSubnet(network, prefix, "ipv4");
}
for (const [network, prefix] of [
  ["::", 96],
  ["::1", 128],
  ["fc00::", 7],
  ["fe80::", 10],
  ["fec0::", 10],
  ["ff00::", 8],
  ["::ffff:0:0", 96],
  ["64:ff9b::", 96],
  ["64:ff9b:1::", 48],
  ["2002::", 16],
  ["2001::", 32],
] as const) {
  PRIVATE_ADDRESSES.addSubnet(network, prefix, "ipv6");
}

/** A configuration refusal: flag, endpoint, bound or a caller-side malformed candidate. */
export class ResearchConfigError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ResearchConfigError";
  }
}

/** A transport or HTTP refusal. The remote body, query and token are never included. */
export class ResearchHttpError extends Error {
  readonly status: number | undefined;

  constructor(message: string, status?: number) {
    super(message);
    this.name = "ResearchHttpError";
    this.status = status;
  }
}

/** A finite request deadline elapsed and the request was aborted. */
export class ResearchTimeoutError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ResearchTimeoutError";
  }
}

/** A payload that cannot be turned into complete, provenanced hits. */
export class ResearchParseError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ResearchParseError";
  }
}

export interface ScienceDiscoverySourceAdapterOptions {
  /** The ScienceDiscovery service base URL. Required: there is no default endpoint. */
  endpoint: string;
  /** Injected for tests; the default suite always injects a recorded response. */
  fetch?: typeof fetch;
  now?: () => string;
  /** Environment source for the opt-in flag and token; defaults to `process.env`. */
  env?: NodeJS.ProcessEnv;
  /** Finite request deadline in milliseconds. */
  timeoutMs?: number;
  /** Maximum response body size in bytes. */
  maxResponseBytes?: number;
}

function safeMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function positive(value: number | undefined, fallback: number, name: string): number {
  if (value === undefined) return fallback;
  if (!Number.isFinite(value) || value <= 0) {
    throw new ResearchConfigError(`${name} must be a positive finite number`);
  }
  return value;
}

function privateHost(hostname: string): boolean {
  const host = hostname.toLowerCase().replace(/\.$/, "");
  if (host === "localhost" || host.endsWith(".localhost") || host.endsWith(".local")) {
    return true;
  }
  const address =
    host.startsWith("[") && host.endsWith("]") ? host.slice(1, -1) : host;
  const family = isIP(address);
  if (family === 4) return PRIVATE_ADDRESSES.check(address, "ipv4");
  if (family === 6) return PRIVATE_ADDRESSES.check(address, "ipv6");
  return false;
}

function endpointBase(value: string): URL {
  let endpoint: URL;
  try {
    endpoint = new URL(value);
  } catch {
    throw new ResearchConfigError("ScienceDiscovery endpoint must be an absolute URL");
  }
  if (endpoint.protocol !== "https:") {
    throw new ResearchConfigError("ScienceDiscovery endpoint must use https");
  }
  if (endpoint.username !== "" || endpoint.password !== "") {
    throw new ResearchConfigError("ScienceDiscovery endpoint must not embed credentials");
  }
  if (endpoint.search !== "" || endpoint.hash !== "") {
    throw new ResearchConfigError("ScienceDiscovery endpoint must not include a query or fragment");
  }
  if (privateHost(endpoint.hostname)) {
    throw new ResearchConfigError(
      "ScienceDiscovery endpoint must not point to localhost or a private address",
    );
  }
  if (!endpoint.pathname.endsWith("/")) endpoint.pathname += "/";
  return endpoint;
}

function safeSourceUrl(value: string): boolean {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return false;
  }
  if (url.protocol !== "https:" && url.protocol !== "http:") return false;
  if (url.username !== "" || url.password !== "") return false;
  if (privateHost(url.hostname)) return false;
  return true;
}

function record(value: unknown): Record<string, unknown> | null {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return null;
  }
  return value as Record<string, unknown>;
}

function parseCandidate(value: unknown, at: number): SourceCandidate {
  const hit = record(value);
  if (!hit) {
    throw new ResearchParseError(`ScienceDiscovery search hit ${at} is not an object`);
  }
  const id = hit.id;
  if (typeof id !== "string" || id.trim() === "") {
    throw new ResearchParseError(`ScienceDiscovery search hit ${at} has no stable id`);
  }
  const url = hit.url;
  if (typeof url !== "string" || !safeSourceUrl(url)) {
    throw new ResearchParseError(`ScienceDiscovery search hit ${at} has no valid url`);
  }
  const title = hit.title;
  if (typeof title !== "string") {
    throw new ResearchParseError(`ScienceDiscovery search hit ${at} has no title`);
  }
  const kind = hit.kind;
  if (typeof kind !== "string" || !SOURCE_KINDS.has(kind)) {
    throw new ResearchParseError(`ScienceDiscovery search hit ${at} has an invalid kind`);
  }
  const published = hit.published_at;
  if (!(typeof published === "string" || published === null)) {
    throw new ResearchParseError(`ScienceDiscovery search hit ${at} has an invalid publication date`);
  }
  return {
    id,
    url,
    title,
    kind: kind as SourceKind,
    published_at: published,
  };
}

function parseSearch(payload: unknown, limit: number): SourceCandidate[] {
  const body = record(payload);
  if (!body || !Array.isArray(body.hits)) {
    throw new ResearchParseError("ScienceDiscovery search returned no hit list");
  }
  const candidates = body.hits.map((hit, index) => parseCandidate(hit, index));
  return candidates.slice(0, limit);
}

interface ParsedHit {
  url: string;
  title: string;
  published_at: string | null;
  license: string | null;
  content: string;
}

function parseHit(payload: unknown, requestedId: string): ParsedHit {
  const body = record(payload);
  const hit = body ? record(body.hit) : null;
  if (!hit) {
    throw new ResearchParseError("ScienceDiscovery fetch returned no hit");
  }
  const id = hit.id;
  if (id !== undefined) {
    if (typeof id !== "string" || id.trim() === "") {
      throw new ResearchParseError("ScienceDiscovery fetch hit has no stable id");
    }
    if (id !== requestedId) {
      throw new ResearchParseError(
        "ScienceDiscovery fetch hit id does not match the requested candidate",
      );
    }
  }
  const url = hit.url;
  if (typeof url !== "string" || !safeSourceUrl(url)) {
    throw new ResearchParseError("ScienceDiscovery fetch hit has no valid url");
  }
  const title = hit.title;
  if (typeof title !== "string") {
    throw new ResearchParseError("ScienceDiscovery fetch hit has no title");
  }
  const published = hit.published_at;
  if (!(typeof published === "string" || published === null)) {
    throw new ResearchParseError("ScienceDiscovery fetch hit has an invalid publication date");
  }
  const license = hit.license;
  if (!(typeof license === "string" || license === null)) {
    throw new ResearchParseError("ScienceDiscovery fetch hit has an invalid licence");
  }
  const content = hit.content;
  if (typeof content !== "string" || content.trim() === "") {
    throw new ResearchParseError("ScienceDiscovery fetch hit has no content");
  }
  return { url, title, published_at: published, license, content };
}

function responseText(response: Response, maxBytes: number, label: string): Promise<string> {
  const declared = response.headers.get("content-length");
  if (declared !== null) {
    const bytes = Number(declared);
    if (Number.isFinite(bytes) && bytes > maxBytes) {
      throw new ResearchHttpError(
        `ScienceDiscovery ${label} response exceeded ${maxBytes} bytes`,
        response.status,
      );
    }
  }
  if (!response.body) {
    return response.text().then((text) => {
      if (Buffer.byteLength(text, "utf8") > maxBytes) {
        throw new ResearchHttpError(
          `ScienceDiscovery ${label} response exceeded ${maxBytes} bytes`,
        );
      }
      return text;
    });
  }
  return (async () => {
    const reader = response.body!.getReader();
    const chunks: Uint8Array[] = [];
    let total = 0;
    try {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        if (!value) continue;
        total += value.byteLength;
        if (total > maxBytes) {
          await reader.cancel();
          throw new ResearchHttpError(
            `ScienceDiscovery ${label} response exceeded ${maxBytes} bytes`,
            response.status,
          );
        }
        chunks.push(value);
      }
    } finally {
      reader.releaseLock();
    }
    return new TextDecoder().decode(
      Buffer.concat(chunks.map((chunk) => Buffer.from(chunk))),
    );
  })();
}

/**
 * A committed deterministic fixture source for ScienceDiscovery tests. It is
 * the `SourceAdapter` fixture implementation, not a live client, and shares
 * the generic fixture validation without touching the network.
 */
export class FixtureScienceDiscoverySource implements SourceAdapter {
  readonly id = "science-discovery-fixture";
  readonly #adapter: FixtureSourceAdapter;

  constructor(
    documents: readonly FixtureSourceDocument[],
    options: { now?: () => string } = {},
  ) {
    this.#adapter = new FixtureSourceAdapter(documents, options);
  }

  search(
    query: string,
    options: SourceSearchOptions = {},
  ): Promise<SourceCandidate[]> {
    return this.#adapter.search(query, options);
  }

  fetch(
    candidate: SourceCandidate,
    options: { now?: string } = {},
  ): Promise<FetchedSource> {
    return this.#adapter.fetch(candidate, options);
  }
}

/**
 * The live ScienceDiscovery literature adapter. It calls one configured
 * ScienceDiscovery endpoint, sends the query as JSON data (never as a URL),
 * and refuses every failure. It never fetches a candidate URL and never falls
 * back to fixture data.
 */
export class ScienceDiscoverySourceAdapter implements SourceAdapter {
  readonly id = "science-discovery";
  readonly #endpoint: URL;
  readonly #fetch: typeof fetch;
  readonly #now: () => string;
  readonly #env: NodeJS.ProcessEnv;
  readonly #timeoutMs: number;
  readonly #maxResponseBytes: number;

  constructor(options: ScienceDiscoverySourceAdapterOptions) {
    this.#endpoint = endpointBase(options.endpoint);
    this.#fetch = options.fetch ?? globalThis.fetch;
    this.#now = options.now ?? (() => new Date().toISOString());
    this.#env = options.env ?? process.env;
    this.#timeoutMs = positive(options.timeoutMs, DEFAULT_TIMEOUT_MS, "timeoutMs");
    this.#maxResponseBytes = positive(
      options.maxResponseBytes,
      DEFAULT_MAX_RESPONSE_BYTES,
      "maxResponseBytes",
    );
  }

  async search(
    query: string,
    options: SourceSearchOptions = {},
  ): Promise<SourceCandidate[]> {
    this.#requireLive();
    const requested = options.limit ?? DEFAULT_LIMIT;
    const limit = Number.isFinite(requested)
      ? Math.min(Math.max(Math.trunc(requested), 0), MAX_LIMIT)
      : DEFAULT_LIMIT;
    const request: Record<string, unknown> = { query, limit };
    if (typeof options.cutoff === "string" && options.cutoff !== "") {
      request.cutoff = options.cutoff;
    }
    const payload = await this.#post(SEARCH_PATH, request, "search", [query]);
    return parseSearch(payload, limit);
  }

  async fetch(
    candidate: SourceCandidate,
    options: { now?: string } = {},
  ): Promise<FetchedSource> {
    this.#requireLive();
    if (typeof candidate.id !== "string" || candidate.id.trim() === "") {
      throw new ResearchConfigError("ScienceDiscovery candidate has no stable id");
    }
    const payload = await this.#post(FETCH_PATH, { id: candidate.id }, "fetch", []);
    const hit = parseHit(payload, candidate.id);
    return {
      candidate,
      content: hit.content,
      url: hit.url,
      title: hit.title,
      published_at: hit.published_at,
      retrieved_at: options.now ?? this.#now(),
      license: hit.license,
      content_hash: hashContent(hit.content),
    };
  }

  #requireLive(): void {
    if (this.#env.LATENT_RESEARCH_LIVE !== "1") {
      throw new ResearchConfigError(
        "ScienceDiscovery live retrieval is off; set LATENT_RESEARCH_LIVE=1 to enable it",
      );
    }
  }

  #redact(text: string, sensitive: readonly string[]): string {
    let safe = text;
    for (const value of sensitive) {
      if (value !== "") safe = safe.split(value).join("[redacted]");
    }
    return safe;
  }

  async #post(
    path: string,
    body: unknown,
    label: string,
    sensitive: readonly string[],
  ): Promise<unknown> {
    const token = this.#env.LATENT_RESEARCH_TOKEN;
    const headers: Record<string, string> = {
      Accept: "application/json",
      "Content-Type": "application/json",
    };
    if (typeof token === "string" && token !== "") {
      headers.Authorization = `Bearer ${token}`;
    }
    const url = new URL(path, this.#endpoint).toString();
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    const timeout = new Promise<never>((_resolve, reject) => {
      timer = setTimeout(() => {
        controller.abort();
        reject(new ResearchTimeoutError(
          `ScienceDiscovery ${label} timed out after ${this.#timeoutMs}ms`,
        ));
      }, this.#timeoutMs);
    });
    try {
      let response: Response;
      try {
        response = await Promise.race([
          this.#fetch(url, {
            method: "POST",
            headers,
            body: JSON.stringify(body),
            redirect: "manual",
            signal: controller.signal,
          }),
          timeout,
        ]);
      } catch (error) {
        if (error instanceof ResearchTimeoutError) throw error;
        const detail = this.#redact(safeMessage(error), [
          token ?? "",
          ...sensitive,
        ]);
        throw new ResearchHttpError(
          `ScienceDiscovery ${label} failed${detail === "" ? "" : `: ${detail}`}`,
        );
      }
      if (response.status >= 300 && response.status < 400) {
        throw new ResearchHttpError(
          `ScienceDiscovery ${label} refused a redirect (HTTP ${response.status})`,
          response.status,
        );
      }
      if (!response.ok) {
        throw new ResearchHttpError(
          `ScienceDiscovery ${label} returned HTTP ${response.status}`,
          response.status,
        );
      }
      let text: string;
      try {
        text = await Promise.race([
          responseText(response, this.#maxResponseBytes, label),
          timeout,
        ]);
      } catch (error) {
        if (error instanceof ResearchTimeoutError) throw error;
        if (error instanceof ResearchHttpError) throw error;
        const detail = this.#redact(safeMessage(error), [
          token ?? "",
          ...sensitive,
        ]);
        throw new ResearchHttpError(
          `ScienceDiscovery ${label} response failed${
            detail === "" ? "" : `: ${detail}`
          }`,
          response.status,
        );
      }
      try {
        return JSON.parse(text) as unknown;
      } catch {
        throw new ResearchParseError(`ScienceDiscovery ${label} returned invalid JSON`);
      }
    } finally {
      if (timer !== undefined) clearTimeout(timer);
    }
  }
}
