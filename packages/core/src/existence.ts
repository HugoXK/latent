import type { BriefValidator, Claim, Source } from "./types.js";

/**
 * The kinds of external object an existence check can ask about. Every source
 * kind that names something outside the document has one; `expert` does not,
 * because a person is not a record a provider can look up.
 */
export type ExistenceKind =
  | "part"
  | "paper"
  | "doi"
  | "web"
  | "wiki"
  | "dataset"
  | "experiment";

const KIND_BY_SOURCE: Partial<Record<Source["kind"], ExistenceKind>> = {
  registry: "part",
  paper: "paper",
  wiki: "wiki",
  dataset: "dataset",
  web: "web",
  experiment: "experiment",
};

/**
 * Map a source to the object a provider must confirm. A `null` means the source
 * has no mapped external object. `checkClaimExistence` skips a `null` kind
 * instead of failing the claim closed, because `expert` is a local vertical with
 * no registry to ask, and the current `Source` union makes any other unmapped
 * kind unreachable. Add a mapping here when a new kind becomes reachable.
 */
export function existenceKind(source: Source): ExistenceKind | null {
  return KIND_BY_SOURCE[source.kind] ?? null;
}

export interface ExistenceQuery {
  kind: ExistenceKind;
  id: string;
}

export interface ExistenceResult extends ExistenceQuery {
  exists: boolean | null;
  source: string;
  checked_at: string;
  detail?: string | null;
  /**
   * The provider itself failed (offline, timeout, throw). The answer is unknown
   * rather than absent, so the claim is `unknown`, never `unsupported`.
   */
  failed?: boolean;
}

export interface ExistenceProvider {
  check(query: ExistenceQuery): Promise<ExistenceResult>;
}

export interface ExistenceIssue {
  code: string;
  message: string;
}

export interface ExistenceCheck {
  claim_id: string;
  ok: boolean;
  results: ExistenceResult[];
  issues: ExistenceIssue[];
}

/** The host of an id, with no path, query or fragment: safe to log. */
export function hostOnly(id: string): string {
  try {
    const url = new URL(id);
    return url.host.length > 0 ? url.host : "(no host)";
  } catch {
    return "(not a url)";
  }
}

function redactUrls(text: string, id: string): string {
  if (id.length === 0) return text;
  return text.split(id).join(hostOnly(id));
}

function errorText(error: unknown): string {
  if (error instanceof Error) {
    return error.message.length > 0 ? error.message : error.name;
  }
  return String(error);
}

export interface FixtureExistenceOptions {
  exists?: Partial<Record<ExistenceKind, string[]>>;
  missing?: Partial<Record<ExistenceKind, string[]>>;
  offline?: boolean;
  now?: () => string;
}

/**
 * Deterministic fixtures for the existence port. An ID that is in neither list
 * is `null` (unknown), not a pass: a registry outage must not become a PASS.
 */
export class FixtureExistenceProvider implements ExistenceProvider {
  constructor(private readonly options: FixtureExistenceOptions = {}) {}

  async check(query: ExistenceQuery): Promise<ExistenceResult> {
    const checkedAt = (this.options.now ?? (() => new Date().toISOString()))();
    if (this.options.offline === true) {
      return {
        ...query,
        exists: null,
        failed: true,
        source: "fixture-offline",
        checked_at: checkedAt,
        detail: "provider offline",
      };
    }
    const exists = this.options.exists?.[query.kind] ?? [];
    const missing = this.options.missing?.[query.kind] ?? [];
    if (exists.includes(query.id)) {
      return {
        ...query,
        exists: true,
        source: "fixture",
        checked_at: checkedAt,
        detail: "present in the fixture",
      };
    }
    if (missing.includes(query.id)) {
      return {
        ...query,
        exists: false,
        source: "fixture",
        checked_at: checkedAt,
        detail: "absent from the fixture",
      };
    }
    return {
      ...query,
      exists: null,
      source: "fixture",
      checked_at: checkedAt,
      detail: "not in the fixture",
    };
  }
}

/** One cached answer; `expires_at` is an epoch millisecond clock reading. */
export interface CachedExistenceEntry {
  result: ExistenceResult;
  expires_at: number;
  ttl_ms: number;
  negative: boolean;
}

export interface CachedExistenceOptions {
  rateLimitMs?: number;
  now?: () => number;
  /** How long a definitive answer (true or false) is reused. */
  ttlMs?: number;
  /** A shorter TTL for `exists: null`, so an outage is not cached forever. */
  negativeTtlMs?: number;
  /** How many checks may be in flight at once; the rest queue. */
  maxConcurrent?: number;
}

const DEFAULT_TTL_MS = 10 * 60_000;
const DEFAULT_NEGATIVE_TTL_MS = 60_000;
const DEFAULT_MAX_CONCURRENT = 4;

function positive(value: number | undefined, fallback: number, name: string): number {
  if (value === undefined) return fallback;
  if (!Number.isFinite(value) || value <= 0) {
    throw new RangeError(`${name} must be a positive number, got ${String(value)}`);
  }
  return value;
}

function positiveInteger(
  value: number | undefined,
  fallback: number,
  name: string,
): number {
  const candidate = value ?? fallback;
  if (!Number.isInteger(candidate) || candidate < 1) {
    throw new RangeError(
      `${name} must be a whole number of at least 1, got ${String(candidate)}`,
    );
  }
  return candidate;
}

/**
 * Cache, single-flight and rate-limit an existence provider. A repeated query is
 * free until its TTL runs out; a null answer is cached for the shorter negative
 * TTL so an offline provider can recover; concurrent checks of the same query
 * share one in-flight request and the whole provider sends at most
 * `maxConcurrent` requests at a time.
 */
export class CachedExistenceProvider implements ExistenceProvider {
  readonly #inner: ExistenceProvider;
  readonly #cache = new Map<string, CachedExistenceEntry>();
  readonly #inflight = new Map<string, Promise<ExistenceResult>>();
  readonly #waiters: Array<() => void> = [];
  readonly #rateLimitMs: number;
  readonly #ttlMs: number;
  readonly #negativeTtlMs: number;
  readonly #maxConcurrent: number;
  readonly #now: () => number;
  #active = 0;
  #last = 0;

  constructor(inner: ExistenceProvider, options: CachedExistenceOptions = {}) {
    this.#inner = inner;
    this.#rateLimitMs = Math.max(0, options.rateLimitMs ?? 0);
    this.#ttlMs = positive(options.ttlMs, DEFAULT_TTL_MS, "ttlMs");
    this.#negativeTtlMs = positive(
      options.negativeTtlMs,
      DEFAULT_NEGATIVE_TTL_MS,
      "negativeTtlMs",
    );
    this.#maxConcurrent = positiveInteger(
      options.maxConcurrent,
      DEFAULT_MAX_CONCURRENT,
      "maxConcurrent",
    );
    this.#now = options.now ?? (() => Date.now());
  }

  /** The cache entry for a query, or null: lets a caller show why it re-asked. */
  entry(query: ExistenceQuery): CachedExistenceEntry | null {
    return this.#cache.get(`${query.kind}:${query.id}`) ?? null;
  }

  get size(): number {
    return this.#cache.size;
  }

  async check(query: ExistenceQuery): Promise<ExistenceResult> {
    const key = `${query.kind}:${query.id}`;
    const cached = this.#cache.get(key);
    if (cached) {
      if (cached.expires_at > this.#now()) return cached.result;
      this.#cache.delete(key);
    }
    const inflight = this.#inflight.get(key);
    if (inflight) return inflight;
    const promise = this.#load(query, key);
    this.#inflight.set(key, promise);
    try {
      return await promise;
    } finally {
      this.#inflight.delete(key);
    }
  }

  async #load(query: ExistenceQuery, key: string): Promise<ExistenceResult> {
    await this.#acquire();
    try {
      const gap = this.#rateLimitMs - (this.#now() - this.#last);
      if (gap > 0) {
        await new Promise((resolve) => setTimeout(resolve, gap));
      }
      this.#last = this.#now();
      const result = await this.#inner.check(query);
      const negative = result.exists === null;
      const ttl = negative ? this.#negativeTtlMs : this.#ttlMs;
      this.#cache.set(key, {
        result,
        expires_at: this.#now() + ttl,
        ttl_ms: ttl,
        negative,
      });
      return result;
    } finally {
      this.#release();
    }
  }

  async #acquire(): Promise<void> {
    if (this.#active < this.#maxConcurrent) {
      this.#active += 1;
      return;
    }
    await new Promise<void>((resolve) => {
      this.#waiters.push(resolve);
    });
  }

  #release(): void {
    const next = this.#waiters.shift();
    if (next) {
      next();
      return;
    }
    this.#active -= 1;
  }
}

export interface ExistenceCheckOptions {
  /** Receives one redacted line per failed check: kind, host and reason only. */
  log?: (line: string) => void;
}

/**
 * Check every source that names an external object. A source that cannot be
 * checked produces an issue, so the claim is demoted rather than silently
 * released as `verified`.
 */
export async function checkClaimExistence(
  claim: Claim,
  provider: ExistenceProvider,
  options: ExistenceCheckOptions = {},
): Promise<ExistenceCheck> {
  const checkedAt = new Date().toISOString();
  const results: ExistenceResult[] = [];
  for (const source of claim.sources) {
    const kind = existenceKind(source);
    if (!kind) continue;
    const query: ExistenceQuery = { kind, id: source.url };
    try {
      results.push(await provider.check(query));
    } catch (error) {
      const reason = redactUrls(errorText(error), source.url);
      options.log?.(
        `existence check failed for ${kind} ${hostOnly(source.url)}: ${reason}`,
      );
      results.push({
        ...query,
        exists: null,
        failed: true,
        source: "provider-error",
        checked_at: checkedAt,
        detail: `provider failed: ${reason}`,
      });
    }
  }
  const issues: ExistenceIssue[] = results.flatMap((result) => {
    if (result.exists === true) return [];
    const where = `${result.kind} ${hostOnly(result.id)}`;
    if (result.exists === false) {
      return [{ code: "MISSING_OBJECT", message: `${where} does not exist` }];
    }
    return [
      {
        code: "EXISTENCE_UNKNOWN",
        message: result.failed === true
          ? `${where} could not be checked; failing closed`
          : `${where} could not be verified; failing closed`,
      },
    ];
  });
  return {
    claim_id: claim.id,
    ok: issues.length === 0,
    results,
    issues,
  };
}

/**
 * Apply the check to a claim. It only ever demotes: a missing object is
 * `unsupported`, a failed provider is `unknown`, and an unanswered source is
 * `inferred`, which the brief shows with its reason.
 */
export function applyExistence(
  claim: Claim,
  results: ExistenceResult[],
  now = new Date().toISOString(),
): Claim {
  if (claim.status !== "verified" || results.length === 0) return claim;
  const demote = (status: "unsupported" | "unknown" | "inferred"): Claim => ({
    ...claim,
    status,
    verifier: "existence-v1",
    verified_at: now,
  });
  if (results.some((result) => result.exists === false)) {
    return demote("unsupported");
  }
  if (results.some((result) => result.failed === true)) {
    return demote("unknown");
  }
  if (results.some((result) => result.exists !== true)) {
    return demote("inferred");
  }
  return { ...claim, verifier: "existence-v1", verified_at: now };
}

/**
 * Turn a set of checks into the brief's existence validator. A demotion always
 * names its reason, and a URL is reduced to its host so the line is safe to log.
 */
export function existenceValidator(
  checks: Iterable<ExistenceCheck>,
): BriefValidator {
  const list = [...checks];
  if (list.length === 0) {
    return {
      name: "existence",
      status: "skipped",
      detail: "no claim carried an existence query",
    };
  }
  const demoted = list.filter((check) => !check.ok);
  if (demoted.length === 0) {
    return { name: "existence", status: "pass", detail: null };
  }
  const reasons = demoted.map((check) => {
    const codes = [...new Set(check.issues.map((issue) => issue.code))].join("+");
    const where = check.results
      .filter((result) => result.exists !== true)
      .map((result) => `${result.kind} ${hostOnly(result.id)}`)
      .join(", ");
    return `${check.claim_id}: ${codes} (${where})`;
  });
  return { name: "existence", status: "fail", detail: reasons.join("; ") };
}
