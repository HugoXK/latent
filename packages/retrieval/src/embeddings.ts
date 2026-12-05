import { tokenize } from "./tokenize.js";

export interface EmbeddingProvider {
  readonly name: string;
  /** `options.signal` cancels the call; a caller holding this interface can pass it. */
  embed(
    texts: string[],
    options?: { signal?: AbortSignal },
  ): Promise<number[][]>;
  /**
   * Embed a search query (#171). Optional, because most providers treat a query
   * exactly like a document; a provider that wants a prefix or a different model
   * implements it, and the index then counts query embeddings separately from
   * corpus embeddings.
   */
  embedQuery?(text: string, options?: { signal?: AbortSignal }): Promise<number[]>;
}

function fnv1a(text: string): number {
  let hash = 0x811c9dc5;
  for (let index = 0; index < text.length; index += 1) {
    hash ^= text.charCodeAt(index);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash >>> 0;
}

/**
 * A deterministic, offline feature-hashing embedding. It is lexical, not a
 * semantic model: use `HttpEmbeddingProvider` for a real embedding provider.
 */
export class HashingEmbeddingProvider implements EmbeddingProvider {
  readonly name = "hashing-v1";
  readonly #dimensions: number;

  constructor(dimensions = 128) {
    if (!Number.isInteger(dimensions) || dimensions <= 0) {
      throw new Error("dimensions must be a positive integer");
    }
    this.#dimensions = dimensions;
  }

  async embed(texts: string[]): Promise<number[][]> {
    return texts.map((text) => {
      const vector = new Array<number>(this.#dimensions).fill(0);
      for (const token of tokenize(text)) {
        const hash = fnv1a(token);
        const index = hash % this.#dimensions;
        const sign = (hash & 1) === 0 ? 1 : -1;
        vector[index] = (vector[index] ?? 0) + sign;
      }
      const norm = Math.sqrt(
        vector.reduce((sum, value) => sum + value * value, 0),
      );
      return norm === 0 ? vector : vector.map((value) => value / norm);
    });
  }
}

export type EmbeddingFetch = (
  url: string,
  init: {
    method: string;
    headers: Record<string, string>;
    body: string;
    signal?: AbortSignal;
  },
) => Promise<{
  ok: boolean;
  status: number;
  text(): Promise<string>;
  json(): Promise<unknown>;
  headers?: { get(name: string): string | null };
}>;

/**
 * #175: the failure modes a caller has to be able to tell apart. A bare `Error`
 * collapsed "the provider is rate limiting us, retry later" with "the request is
 * malformed, never retry" — a caller could only guess.
 */
export type EmbeddingErrorCode =
  | "EMBEDDING_TIMEOUT"
  | "EMBEDDING_ABORTED"
  | "EMBEDDING_RATE_LIMITED"
  | "EMBEDDING_UPSTREAM_5XX"
  | "EMBEDDING_REQUEST_REJECTED"
  | "EMBEDDING_NETWORK"
  | "EMBEDDING_BAD_RESPONSE"
  | "EMBEDDING_INPUT_TOO_LONG"
  | "EMBEDDING_INVALID_INPUT"
  | "EMBEDDING_DIMENSION_MISMATCH";

export class EmbeddingError extends Error {
  readonly code: EmbeddingErrorCode;
  /** The HTTP status, when the failure came with a response. */
  readonly status: number | undefined;
  /** From `Retry-After`, when the provider sent one. */
  readonly retryAfterMs: number | undefined;

  constructor(
    code: EmbeddingErrorCode,
    message: string,
    options: { status?: number; retryAfterMs?: number } = {},
  ) {
    super(message);
    this.name = "EmbeddingError";
    this.code = code;
    this.status = options.status;
    this.retryAfterMs = options.retryAfterMs;
  }
}

export interface HttpEmbeddingOptions {
  baseUrl: string;
  apiKey: string;
  model: string;
  /** The vector width `model` declares. When set, a mismatch is refused. */
  dimensions?: number;
  /** Inputs per request. A provider that caps its batch would otherwise reject. */
  maxBatch?: number;
  /** Ceiling on one request, abort included. */
  timeoutMs?: number;
  /** Retries after the first attempt, for a transient fault only. */
  maxRetries?: number;
  /** Longest single input, in characters. Longer is refused, never truncated. */
  maxChars?: number;
  /** Base of the exponential backoff. */
  baseBackoffMs?: number;
  /** Ceiling on one backoff, `Retry-After` included. */
  maxBackoffMs?: number;
  fetchImpl?: EmbeddingFetch;
  /** Injected in tests so a backoff sequence is asserted without waiting. */
  sleepImpl?: (ms: number) => Promise<void>;
  /** Injected in tests so jitter is deterministic. */
  random?: () => number;
}

const RETRYABLE: ReadonlySet<EmbeddingErrorCode> = new Set<EmbeddingErrorCode>([
  "EMBEDDING_RATE_LIMITED",
  "EMBEDDING_UPSTREAM_5XX",
  "EMBEDDING_NETWORK",
]);

/** `Retry-After` is either a number of seconds or an HTTP date; else `undefined`. */
function parseRetryAfter(value: string | null, now: number): number | undefined {
  if (value === null) return undefined;
  const seconds = Number(value.trim());
  if (Number.isFinite(seconds) && seconds >= 0) return Math.round(seconds * 1000);
  const at = Date.parse(value);
  if (Number.isFinite(at)) return Math.max(0, at - now);
  return undefined;
}

/**
 * An OpenAI-compatible `/embeddings` adapter. Tests inject `fetchImpl`; the
 * default uses the global fetch and is never exercised in CI.
 *
 * #175: `embed` fans a long input out into `maxBatch`-sized requests, bounds each
 * one with `timeoutMs`, retries a transient fault with exponential backoff, and
 * raises `EmbeddingError` for every path a caller has to branch on.
 */
export class HttpEmbeddingProvider implements EmbeddingProvider {
  readonly name = "http-embeddings-v1";
  readonly #baseUrl: string;
  readonly #apiKey: string;
  readonly #model: string;
  readonly #dimensions: number | undefined;
  readonly #maxBatch: number;
  readonly #timeoutMs: number;
  readonly #maxRetries: number;
  readonly #maxChars: number;
  readonly #baseBackoffMs: number;
  readonly #maxBackoffMs: number;
  readonly #fetch: EmbeddingFetch;
  readonly #sleep: (ms: number) => Promise<void>;
  readonly #random: () => number;

  constructor(options: HttpEmbeddingOptions) {
    if (!options.baseUrl.trim()) throw new Error("baseUrl is required");
    if (!options.apiKey.trim()) throw new Error("apiKey is required");
    if (!options.model.trim()) throw new Error("model is required");
    if (
      options.dimensions !== undefined &&
      (!Number.isInteger(options.dimensions) || options.dimensions <= 0)
    ) {
      throw new Error("dimensions must be a positive integer");
    }
    const maxBatch = options.maxBatch ?? 64;
    if (!Number.isInteger(maxBatch) || maxBatch <= 0) {
      throw new Error("maxBatch must be a positive integer");
    }
    const maxChars = options.maxChars ?? 8_000;
    if (!Number.isInteger(maxChars) || maxChars <= 0) {
      throw new Error("maxChars must be a positive integer");
    }
    let baseUrl = options.baseUrl;
    while (baseUrl.endsWith("/")) baseUrl = baseUrl.slice(0, -1);
    this.#baseUrl = baseUrl;
    this.#apiKey = options.apiKey;
    this.#model = options.model;
    this.#dimensions = options.dimensions;
    this.#maxBatch = maxBatch;
    this.#maxChars = maxChars;
    this.#timeoutMs = Math.max(1, Math.floor(options.timeoutMs ?? 15_000));
    const retries = options.maxRetries ?? 2;
    if (!Number.isInteger(retries) || retries < 0) {
      throw new Error("maxRetries must be a non-negative integer");
    }
    this.#maxRetries = retries;
    for (const [name, value, fallback] of [
      ["baseBackoffMs", options.baseBackoffMs, 200],
      ["maxBackoffMs", options.maxBackoffMs, 30_000],
      ["timeoutMs", options.timeoutMs, 15_000],
    ] as const) {
      if (value !== undefined && (!Number.isInteger(value) || value < 0)) {
        throw new Error(`${name} must be a non-negative integer`);
      }
      void fallback;
    }
    this.#baseBackoffMs = options.baseBackoffMs ?? 200;
    this.#maxBackoffMs = options.maxBackoffMs ?? 30_000;
    this.#fetch =
      options.fetchImpl ??
      ((url, init) => globalThis.fetch(url, init));
    this.#sleep =
      options.sleepImpl ??
      ((ms) => new Promise((resolve) => setTimeout(resolve, ms)));
    this.#random = options.random ?? Math.random;
  }

  async embed(
    texts: string[],
    options: { signal?: AbortSignal } = {},
  ): Promise<number[][]> {
    texts.forEach((text, index) => {
      if (typeof text !== "string") {
        throw new EmbeddingError(
          "EMBEDDING_INVALID_INPUT",
          `embedding input at ${index} is not a string`,
        );
      }
      if (text.length > this.#maxChars) {
        throw new EmbeddingError(
          "EMBEDDING_INPUT_TOO_LONG",
          `embedding input at ${index} is ${text.length} characters, over the ${this.#maxChars} limit`,
        );
      }
    });
    const out: number[][] = [];
    for (let start = 0; start < texts.length; start += this.#maxBatch) {
      const batch = texts.slice(start, start + this.#maxBatch);
      const vectors = await this.#embedBatch(batch, options.signal);
      out.push(...vectors);
    }
    return out;
  }

  async #embedBatch(batch: string[], signal?: AbortSignal): Promise<number[][]> {
    let attempt = 0;
    for (;;) {
      if (signal?.aborted) {
        throw new EmbeddingError("EMBEDDING_ABORTED", "the embedding call was cancelled");
      }
      try {
        return await this.#requestOnce(batch, signal);
      } catch (error) {
        if (!(error instanceof EmbeddingError) || !RETRYABLE.has(error.code)) throw error;
        if (attempt >= this.#maxRetries) throw error;
        await this.#sleepUnlessAborted(
          this.#backoffFor(attempt, error.retryAfterMs),
          signal,
        );
        attempt += 1;
      }
    }
  }

  /** Waits out a backoff, but a cancel during it returns at once. */
  async #sleepUnlessAborted(ms: number, signal?: AbortSignal): Promise<void> {
    if (signal === undefined) {
      await this.#sleep(ms);
      return;
    }
    if (signal.aborted) {
      throw new EmbeddingError("EMBEDDING_ABORTED", "the embedding call was cancelled");
    }
    await new Promise<void>((resolve, reject) => {
      const onAbort = () => {
        reject(new EmbeddingError("EMBEDDING_ABORTED", "the embedding call was cancelled"));
      };
      signal.addEventListener("abort", onAbort, { once: true });
      this.#sleep(ms).then(
        () => {
          signal.removeEventListener("abort", onAbort);
          resolve();
        },
        (error: unknown) => {
          signal.removeEventListener("abort", onAbort);
          reject(error instanceof Error ? error : new Error(String(error)));
        },
      );
    });
  }

  #backoffFor(attempt: number, retryAfterMs: number | undefined): number {
    const exponential = this.#baseBackoffMs * 2 ** attempt;
    // A quarter of the delay, so two callers that failed together do not retry
    // together. Deterministic under an injected `random`.
    const jitter = exponential * 0.25 * this.#random();
    const wanted = Math.min(this.#maxBackoffMs, exponential + jitter);
    if (retryAfterMs === undefined) return Math.round(wanted);
    return Math.max(Math.round(wanted), Math.min(this.#maxBackoffMs, retryAfterMs));
  }

  async #requestOnce(batch: string[], signal?: AbortSignal): Promise<number[][]> {
    const controller = new AbortController();
    let timedOut = false;
    const onAbort = () => controller.abort();
    signal?.addEventListener("abort", onAbort, { once: true });
    // The timer covers the body read too: a provider that answers 200 and then
    // stalls the body is as hung as one that never answers.
    const timer = setTimeout(() => {
      timedOut = true;
      controller.abort();
    }, this.#timeoutMs);
    try {
      const response = await this.#fetch(`${this.#baseUrl}/embeddings`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${this.#apiKey}`,
        },
        body: JSON.stringify({ model: this.#model, input: batch }),
        signal: controller.signal,
      });

      if (!response.ok) {
        // Read the body only to let the socket drain; its text is not copied
        // into the message, because a provider may echo the input back.
        await this.#readWithSignal(controller.signal, () => response.text());
        const retryAfterMs = parseRetryAfter(
          response.headers?.get("retry-after") ?? null,
          Date.now(),
        );
        throw this.#httpError(response.status, retryAfterMs);
      }

      const data = (await this.#readWithSignal(controller.signal, () =>
        response.json(),
      )) as { data?: Array<{ embedding?: unknown; index?: unknown }> };
      return this.#mapVectors(data, batch.length);
    } catch (error) {
      if (timedOut) {
        throw new EmbeddingError(
          "EMBEDDING_TIMEOUT",
          `embedding provider did not answer within ${this.#timeoutMs}ms`,
        );
      }
      if (signal?.aborted) {
        throw new EmbeddingError("EMBEDDING_ABORTED", "the embedding call was cancelled");
      }
      if (error instanceof EmbeddingError) throw error;
      const detail = error instanceof Error ? error.message : String(error);
      throw new EmbeddingError("EMBEDDING_NETWORK", `embedding request failed: ${detail}`);
    } finally {
      clearTimeout(timer);
      signal?.removeEventListener("abort", onAbort);
    }
  }

  /**
   * Resolves with `read()` or rejects as soon as the request is cancelled —
   * a body promise cannot be aborted itself, so it is raced.
   */
  async #readWithSignal<T>(signal: AbortSignal, read: () => Promise<T>): Promise<T> {
    return await new Promise<T>((resolve, reject) => {
      const onAbort = () =>
        reject(new EmbeddingError("EMBEDDING_ABORTED", "the embedding call was cancelled"));
      if (signal.aborted) {
        onAbort();
        return;
      }
      signal.addEventListener("abort", onAbort, { once: true });
      read().then(
        (value) => {
          signal.removeEventListener("abort", onAbort);
          resolve(value);
        },
        (error: unknown) => {
          signal.removeEventListener("abort", onAbort);
          reject(error instanceof Error ? error : new Error(String(error)));
        },
      );
    });
  }

  #httpError(status: number, retryAfterMs: number | undefined): EmbeddingError {
    const detail = `embedding provider returned HTTP ${status}`;
    if (status === 429) {
      return new EmbeddingError("EMBEDDING_RATE_LIMITED", detail, { status, retryAfterMs });
    }
    if (status >= 500) {
      return new EmbeddingError("EMBEDDING_UPSTREAM_5XX", detail, { status, retryAfterMs });
    }
    return new EmbeddingError("EMBEDDING_REQUEST_REJECTED", detail, { status });
  }

  /**
   * `entry.index` decides the input a vector belongs to. A provider that returns
   * the right vectors in the wrong order would otherwise attach each vector to
   * the previous document, and every cosine after it would be wrong silently.
   */
  #mapVectors(
    data: { data?: Array<{ embedding?: unknown; index?: unknown }> },
    count: number,
  ): number[][] {
    const entries = data.data;
    if (!Array.isArray(entries) || entries.length !== count) {
      throw new EmbeddingError(
        "EMBEDDING_BAD_RESPONSE",
        "embedding provider returned the wrong number of vectors",
      );
    }
    const indexed = entries.every((entry) => Number.isInteger(entry.index));
    if (indexed) {
      const seen = new Set<number>();
      for (const entry of entries) {
        const index = entry.index as number;
        if (index < 0 || index >= count || seen.has(index)) {
          throw new EmbeddingError(
            "EMBEDDING_BAD_RESPONSE",
            `embedding provider returned index ${index} for ${count} inputs`,
          );
        }
        seen.add(index);
      }
    }
    const mapped: number[][] = new Array<number[]>(count);
    entries.forEach((entry, position) => {
      const target = indexed ? (entry.index as number) : position;
      const vector = entry.embedding;
      if (
        !Array.isArray(vector) ||
        vector.length === 0 ||
        !vector.every(
          (value) => typeof value === "number" && Number.isFinite(value),
        )
      ) {
        throw new EmbeddingError(
          "EMBEDDING_BAD_RESPONSE",
          `embedding provider returned an invalid vector at ${position}`,
        );
      }
      if (this.#dimensions !== undefined && vector.length !== this.#dimensions) {
        throw new EmbeddingError(
          "EMBEDDING_DIMENSION_MISMATCH",
          `embedding provider returned ${vector.length} dimensions for a ${this.#dimensions}-dimension model`,
        );
      }
      mapped[target] = vector as number[];
    });
    return mapped;
  }
}

export function cosine(left: number[], right: number[]): number {
  if (left.length !== right.length) {
    throw new Error("vector dimensions differ");
  }
  let dot = 0;
  let leftNorm = 0;
  let rightNorm = 0;
  for (let index = 0; index < left.length; index += 1) {
    const a = left[index] ?? 0;
    const b = right[index] ?? 0;
    dot += a * b;
    leftNorm += a * a;
    rightNorm += b * b;
  }
  if (leftNorm === 0 || rightNorm === 0) return 0;
  return dot / (Math.sqrt(leftNorm) * Math.sqrt(rightNorm));
}
