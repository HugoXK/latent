import { createHash } from "node:crypto";
import { mkdirSync, readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import Fastify, { type FastifyInstance, type FastifyReply } from "fastify";
import {
  ApplicationNotFoundError,
  ApplicationValidationError,
  BiosafetyError,
  BriefValidationError,
  ConstraintAnswerError,
  ConstraintError,
  GateError,
  TransitionError,
  createApplication,
} from "@latent/core";
import type { IdeaStatus, Privacy } from "@latent/core";
import {
  BudgetExceededError,
  TemplateReconstructor,
  reconstructorFromEnv,
} from "@latent/adapters";
import { Store } from "@latent/store";
import { buildStoreIndex } from "@latent/retrieval";
import type { LocalRetrievalIndex } from "@latent/retrieval";
import { igem } from "@latent/vertical-igem";
import type { Reconstructor } from "@latent/core";
import { createMetrics } from "./metrics.js";
import type { Metrics } from "./metrics.js";
import { runWithTrace, traceAwareStore, traceIdFrom } from "./trace.js";
import { loggerOptions, resolveLogLevel } from "./logging.js";
import type { LogSink } from "./logging.js";
import type { FastifyServerOptions } from "fastify";

export interface ServerOptions {
  store: Store;
  logger?: boolean;
  reconstructor?: Reconstructor;
  /** Injected so a test can read the registry it served from. */
  metrics?: Metrics;
  /** Label for `model_calls_total`; the reconstructor does not expose one. */
  modelProvider?: string;
  /** Test seam: collect the log lines this server writes. */
  logStream?: LogSink;
  /**
   * #170 clock seam. The readiness cache expires after a second and the public
   * rate-limit window after a minute; a test that had to sleep for either would
   * be slow and flaky, so both read the clock through here.
   */
  now?: () => number;
}

// #345: the served version is read from the root `package.json` instead of a
// literal, so a release bump cannot leave `/healthz` reporting the last one.
const VERSION = (
  JSON.parse(
    readFileSync(new URL("../../../package.json", import.meta.url), "utf8"),
  ) as { version: string }
).version;

const PUBLIC_DIR = resolve(dirname(fileURLToPath(import.meta.url)), "..", "public");
const WEB_CSP =
  "default-src 'self'; connect-src 'self'; img-src 'self' data:; " +
  "style-src 'self'; script-src 'self'; base-uri 'none'; form-action 'none'";
const STATIC_ROUTES: Record<string, { file: string; type: string }> = {
  "index.html": { file: "index.html", type: "text/html; charset=utf-8" },
  "assets/app.js": { file: "app.js", type: "text/javascript; charset=utf-8" },
  "assets/lib/render.js": { file: "lib/render.js", type: "text/javascript; charset=utf-8" },
  "assets/style.css": { file: "style.css", type: "text/css; charset=utf-8" },
  "assets/favicon.svg": { file: "favicon.svg", type: "image/svg+xml" },
};
const IDEA_STATUSES: IdeaStatus[] = [
  "fragment",
  "developed",
  "incubating",
  "verifying",
  "viable",
  "parked",
  "killed",
  "briefed",
  "learned",
];

function serveStatic(reply: FastifyReply, route: keyof typeof STATIC_ROUTES) {
  const entry = STATIC_ROUTES[route]!;
  try {
    const body = readFileSync(resolve(PUBLIC_DIR, entry.file));
    reply.header("cache-control", "no-cache");
    reply.header("x-content-type-options", "nosniff");
    if (entry.type.startsWith("text/html")) {
      reply.header("content-security-policy", WEB_CSP);
      reply.header("referrer-policy", "no-referrer");
    }
    return reply.type(entry.type).send(body);
  } catch {
    return reply
      .code(404)
      .send({ error: { code: "NOT_FOUND", message: "asset not found" } });
  }
}

/**
 * A list-query parameter that is present and outside the domain the published
 * contract declares (`openapi/latent.openapi.json`: `limit` is an integer from
 * 1 to 200, `status` is one of the nine idea statuses). Absence is a default,
 * never a rewrite: a caller's mistake must not become a plausible-looking page.
 */
class InvalidQuery extends Error {
  constructor(
    readonly parameter: "limit" | "status",
    message: string,
  ) {
    super(message);
    this.name = "InvalidQuery";
  }
}

/**
 * #170 AC2: a cursor that is not a position in the list. A caller's mistake is a
 * 400, never an empty page — an empty page reads as "that is all there is".
 */
class InvalidCursor extends Error {
  constructor(message = "cursor is not a valid position") {
    super(message);
    this.name = "InvalidCursor";
  }
}

/** #170 AC1: a present but unusable `Idempotency-Key` header. */
class InvalidIdempotencyKey extends Error {
  constructor(message = "Idempotency-Key must be a non-empty string") {
    super(message);
    this.name = "InvalidIdempotencyKey";
  }
}

const LIST_LIMIT_DEFAULT = 50;
const LIST_LIMIT_MAX = 200;
const READY_CACHE_MS = 1_000;
const PUBLIC_RATE_LIMIT = 60;
const PUBLIC_RATE_WINDOW_MS = 60_000;

/**
 * A cursor is the `(created_at, id)` pair the order is built on, base64url'd so
 * it survives a query string. The round-trip is checked on the way in: a string
 * that decodes to something that would not encode back the same way is a
 * malformed cursor, not a position.
 */
function encodeCursor(createdAt: string, id: string): string {
  return Buffer.from(`${createdAt},${id}`, "utf8").toString("base64url");
}

function decodeCursor(raw: unknown): { createdAt: string; id: string } | undefined {
  if (raw === undefined) return undefined;
  if (typeof raw !== "string" || raw === "" || !/^[A-Za-z0-9_-]+$/.test(raw)) {
    throw new InvalidCursor();
  }
  const decoded = Buffer.from(raw, "base64url").toString("utf8");
  if (Buffer.from(decoded, "utf8").toString("base64url") !== raw) {
    throw new InvalidCursor();
  }
  const comma = decoded.lastIndexOf(",");
  if (comma <= 0 || comma === decoded.length - 1) throw new InvalidCursor();
  return { createdAt: decoded.slice(0, comma), id: decoded.slice(comma + 1) };
}

/**
 * JSON with object keys sorted. A body `{"a":1,"b":2}` and `{"b":2,"a":1}` are
 * the same request, and a client or proxy that re-serializes a retry must not
 * turn it into a conflict. Arrays keep their order; JSON has no other ordering
 * to normalize.
 */
function canonicalJson(value: unknown): string {
  if (value === null || typeof value !== "object") {
    return JSON.stringify(value) ?? "null";
  }
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(",")}]`;
  const entries = Object.entries(value as Record<string, unknown>)
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    .map(([name, item]) => `${JSON.stringify(name)}:${canonicalJson(item)}`);
  return `{${entries.join(",")}}`;
}

/** The request identity a key is bound to: method, route and exact body. */
function fingerprintOf(method: string, route: string, body: unknown): string {
  return createHash("sha256")
    .update(`${method} ${route}\n${canonicalJson(body ?? null)}`)
    .digest("hex");
}

/**
 * The public surface #170 AC3 limits: the static UI, `/healthz` and `/readyz`.
 * `/v1/*` carries its own authentication and limits (#164) and is excluded on
 * purpose; `/metrics` is excluded because a scrape that counts itself makes
 * every reading depend on how often it is read.
 */
function isPublicRoute(path: string): boolean {
  return (
    path === "/" ||
    path === "/index.html" ||
    path === "/healthz" ||
    path === "/readyz" ||
    path.startsWith("/ui") ||
    path.startsWith("/assets/")
  );
}

function invalidQueryBody(error: InvalidQuery) {
  return {
    error: {
      code: "INVALID_QUERY",
      message: error.message,
      details: { parameter: error.parameter },
    },
  };
}

/** Absent → the default. Present → digits only, 1..200, or 400. */
function limitFrom(raw: unknown): number {
  if (raw === undefined) return LIST_LIMIT_DEFAULT;
  if (typeof raw !== "string" || !/^\d+$/.test(raw)) {
    throw new InvalidQuery(
      "limit",
      `limit must be an integer from 1 to ${LIST_LIMIT_MAX}`,
    );
  }
  const value = Number(raw);
  if (!Number.isInteger(value) || value < 1 || value > LIST_LIMIT_MAX) {
    throw new InvalidQuery("limit", `limit must be between 1 and ${LIST_LIMIT_MAX}`);
  }
  return value;
}

/** Absent → no filter. Present → membership in the nine statuses, or 400. */
function statusFrom(raw: unknown): IdeaStatus | undefined {
  if (raw === undefined) return undefined;
  if (typeof raw !== "string" || !IDEA_STATUSES.includes(raw as IdeaStatus)) {
    throw new InvalidQuery("status", `status must be one of: ${IDEA_STATUSES.join(", ")}`);
  }
  return raw as IdeaStatus;
}

export function buildServer(options: ServerOptions): FastifyInstance {
  // #205 AC4: resolved even when logging is off, so a typo in
  // LATENT_LOG_LEVEL fails at startup instead of at the first log line.
  const logLevel = resolveLogLevel(process.env.LATENT_LOG_LEVEL);
  const logger: FastifyServerOptions["logger"] =
    options.logger === true
      ? (loggerOptions(logLevel, options.logStream) as FastifyServerOptions["logger"])
      : false;
  const app = Fastify({ logger });
  const { store } = options;
  const now = options.now ?? (() => Date.now());
  const metrics = options.metrics ?? createMetrics();
  const provider = options.modelProvider ?? "template";
  const base = options.reconstructor ?? new TemplateReconstructor();
  // #205 AC1: count the model boundary the server actually calls, so
  // `model_calls_total` cannot drift from the code path that makes the call.
  const reconstructor: Reconstructor = {
    async reconstruct(input) {
      try {
        const output = await base.reconstruct(input);
        metrics.modelCall(provider, "ok");
        return output;
      } catch (error) {
        metrics.modelCall(provider, "error");
        throw error;
      }
    },
  };
  const service = createApplication({
    store: traceAwareStore(store),
    reconstructor,
    vertical: igem,
  });

  // #172: the corpus this server answers from is the store's own fragments and
  // claims, read once per server and never written to disk — a persistent index
  // is #171's card, not this one. `null` means the store holds nothing to
  // search, which is "no evidence", not an error.
  let retrievalIndex: { index: LocalRetrievalIndex; truncated: boolean } | undefined;
  // #356: a `null` build is not a result to freeze — an empty store today can
  // hold a fragment a second later. Only a built index is cached; `truncated`
  // is cached with it so the answer never disagrees with the corpus it read.
  const retrieval = async (): Promise<{
    index: LocalRetrievalIndex | null;
    truncated: boolean;
  }> => {
    if (retrievalIndex) return retrievalIndex;
    const built = await buildStoreIndex(store);
    if (built.index === null) return { index: null, truncated: false };
    retrievalIndex = { index: built.index, truncated: built.truncated };
    return retrievalIndex;
  };

  // #170 AC1: a write is replayable only when it succeeded, and only when the
  // key names the same request. `InvalidIdempotencyKey` is caught by the route,
  // so a header that cannot mean anything is a 400 rather than a silent write.
  const idempotencyFor = (
    method: string,
    route: string,
    body: unknown,
    raw: string | string[] | undefined,
  ): { key: string; fingerprint: string } | null => {
    if (raw === undefined) return null;
    const key = typeof raw === "string" ? raw.trim() : "";
    if (key === "") throw new InvalidIdempotencyKey();
    if (key.length > 255) throw new InvalidIdempotencyKey("Idempotency-Key is at most 255 characters");
    // #170 review B1: the stored key is route-scoped, so the same string on
    // `/v1/fragments` and `/v1/ideas` are two keys, as the docs promise.
    return { key: `${route}:${key}`, fingerprint: fingerprintOf(method, route, body) };
  };

  const replayResponse = (
    reply: FastifyReply,
    prior: { status: number; body: string },
  ) =>
    reply
      .code(prior.status)
      .header("idempotency-replayed", "true")
      .type("application/json; charset=utf-8")
      .send(prior.body);

  const conflictResponse = (reply: FastifyReply) =>
    reply.code(409).send({
      error: {
        code: "IDEMPOTENCY_CONFLICT",
        message: "this Idempotency-Key was already used for a different request",
      },
    });

  // #170 review B2: the key is reserved before the write it protects, so a
  // retry that arrives while the first request is still developing gets a
  // refusal it can retry, not a second idea.
  const inFlightResponse = (reply: FastifyReply) =>
    reply
      .code(409)
      .header("retry-after", "1")
      .send({
        error: {
          code: "IDEMPOTENCY_IN_PROGRESS",
          message: "an earlier request with this Idempotency-Key is still running",
        },
      });

  // #205 AC1: aggregates only — no fragment, claim or key ever reaches this
  // body, so the endpoint needs no auth. `onResponse` skips it: a scrape that
  // counts itself makes every reading depend on how often it is read.
  app.get("/metrics", async (_req, reply) =>
    reply.type("text/plain; version=0.0.4; charset=utf-8").send(metrics.render()),
  );

  // Callback style on purpose: `runWithTrace` opens an AsyncLocalStorage around
  // `done()`, so every handler and every ledger write downstream of this hook —
  // not only the one route that remembered to wrap itself — sees the id.
  // #170 AC3: the public surface is limited per client address, one fixed
  // window per address. The map lives with the server, so two servers in one
  // process do not share a budget and a test cannot leak into another file.
  const publicHits = new Map<string, { count: number; windowStart: number }>();

  app.addHook("onRequest", (req, reply, done) => {
    (req as unknown as { startedAtNs?: bigint }).startedAtNs = process.hrtime.bigint();
    const traceId = traceIdFrom(req.headers["x-request-id"]);
    (req as unknown as { traceId?: string }).traceId = traceId;
    reply.header("x-request-id", traceId);
    const path = (req.url ?? "").split("?")[0] ?? "";
    if (isPublicRoute(path)) {
      const at = now();
      const seen = publicHits.get(req.ip);
      const windowStart =
        seen === undefined || at - seen.windowStart >= PUBLIC_RATE_WINDOW_MS
          ? at
          : seen.windowStart;
      const count = seen === undefined || windowStart !== seen.windowStart ? 0 : seen.count;
      if (count >= PUBLIC_RATE_LIMIT) {
        const retryAfter = Math.max(
          1,
          Math.ceil((windowStart + PUBLIC_RATE_WINDOW_MS - at) / 1_000),
        );
        reply.header("retry-after", String(retryAfter));
        void reply.code(429).send({
          error: {
            code: "RATE_LIMITED",
            message: `public routes allow ${PUBLIC_RATE_LIMIT} requests per minute; retry in ${retryAfter}s`,
          },
        });
        return done();
      }
      publicHits.set(req.ip, { count: count + 1, windowStart });
    }
    runWithTrace(traceId, done);
  });
  app.addHook("onResponse", async (req, reply) => {
    const route = req.routeOptions?.url ?? "unmatched";
    if (route === "/metrics") return;
    const startedAtNs = (req as unknown as { startedAtNs?: bigint }).startedAtNs;
    const durationMs =
      startedAtNs === undefined ? 0 : Number(process.hrtime.bigint() - startedAtNs) / 1e6;
    metrics.httpRequest(route, reply.statusCode, durationMs);
  });

  app.get("/healthz", async () => ({ status: "ok", version: VERSION }));

  // #170 AC4: readiness used to answer 200 with eight COUNTs on every request,
  // including while the store was unreadable. It now answers from a one-second
  // cache, and a store that throws is `503 NOT_READY` — "not ready yet" is an
  // answer, a cheerful 200 from a dead database is not.
  let readyCache: { at: number; counts: ReturnType<typeof service.counts> } | undefined;
  app.get("/readyz", async (_req, reply) => {
    const at = now();
    try {
      if (readyCache === undefined || at - readyCache.at >= READY_CACHE_MS) {
        readyCache = { at, counts: service.counts() };
      }
      return { status: "ok", counts: readyCache.counts };
    } catch {
      return reply.code(503).send({
        error: { code: "NOT_READY", message: "the store is not readable" },
      });
    }
  });

  app.get("/", async (_req, reply) => serveStatic(reply, "index.html"));
  app.get("/index.html", async (_req, reply) => serveStatic(reply, "index.html"));
  app.get("/ui", async (_req, reply) => serveStatic(reply, "index.html"));
  app.get("/ui/", async (_req, reply) => serveStatic(reply, "index.html"));
  app.get("/ui/index.html", async (_req, reply) => serveStatic(reply, "index.html"));
  app.get("/assets/app.js", async (_req, reply) => serveStatic(reply, "assets/app.js"));
  app.get("/assets/lib/render.js", async (_req, reply) =>
    serveStatic(reply, "assets/lib/render.js"),
  );
  app.get("/assets/style.css", async (_req, reply) =>
    serveStatic(reply, "assets/style.css"),
  );
  app.get("/assets/favicon.svg", async (_req, reply) =>
    serveStatic(reply, "assets/favicon.svg"),
  );

  app.get("/v1/fragments", async (req, reply) => {
    try {
      const query = req.query as { limit?: unknown; cursor?: unknown };
      const limit = limitFrom(query.limit);
      const cursor = decodeCursor(query.cursor);
      const page = store.listFragmentsPage(
        limit,
        cursor === undefined ? undefined : { capturedAt: cursor.createdAt, id: cursor.id },
      );
      const last = page.items[page.items.length - 1];
      return {
        items: page.items,
        next_cursor:
          page.hasMore && last !== undefined ? encodeCursor(last.captured_at, last.id) : null,
      };
    } catch (error) {
      if (error instanceof InvalidQuery) {
        return reply.code(400).send(invalidQueryBody(error));
      }
      if (error instanceof InvalidCursor) {
        return reply.code(400).send({
          error: { code: "INVALID_CURSOR", message: error.message },
        });
      }
      throw error;
    }
  });

  // #172: one read-only answer to "does the corpus support this query?".
  // Field names are the retrieval library's, so a caller cannot read one shape
  // here and a different one from `searchEvidence()`.
  app.post("/v1/retrieval/search", async (req, reply) => {
    const body = req.body as { query?: unknown; minScore?: unknown } | null;
    const query = typeof body?.query === "string" ? body.query.trim() : "";
    if (query === "") {
      metrics.retrievalSearch("invalid");
      return reply
        .code(400)
        .send({ error: { code: "INVALID_QUERY", message: "query is required" } });
    }
    let minScore: number | undefined;
    if (body?.minScore !== undefined) {
      const value = body.minScore;
      // A floor outside [0, 1] cannot mean anything: refuse it instead of
      // clamping to a value the caller did not ask for.
      if (
        typeof value !== "number" ||
        !Number.isFinite(value) ||
        value < 0 ||
        value > 1
      ) {
        return reply.code(400).send({
          error: {
            code: "INVALID_MIN_SCORE",
            message: "minScore must be between 0 and 1",
          },
        });
      }
      minScore = value;
    }
    const { index, truncated } = await retrieval();
    if (!index) {
      metrics.retrievalSearch("empty");
      return {
        hits: [],
        weak: [],
        no_match: true,
        evidence_sufficiency: "none",
        corpus_truncated: false,
      };
    }
    const evidence = await index.searchEvidence({
      text: query,
      ...(minScore === undefined ? {} : { minScore }),
    });
    metrics.retrievalSearch(evidence.hits.length > 0 ? "hit" : "empty");
    return {
      hits: evidence.hits,
      weak: evidence.weak,
      no_match: evidence.no_match,
      evidence_sufficiency: evidence.evidence_sufficiency,
      corpus_truncated: truncated,
    };
  });

  app.get("/v1/ideas", async (req, reply) => {
    try {
      // `status` is validated first so a request that gets both wrong is told
      // about `status`; the order is part of the card's contract.
      const query = req.query as { limit?: unknown; status?: unknown; cursor?: unknown };
      const status = statusFrom(query.status);
      const limit = limitFrom(query.limit);
      const after = decodeCursor(query.cursor);
      const page = store.listIdeasPage({
        limit,
        ...(status === undefined ? {} : { status }),
        ...(after === undefined ? {} : { after }),
      });
      const last = page.items[page.items.length - 1];
      return {
        items: page.items,
        next_cursor:
          page.hasMore && last !== undefined
            ? encodeCursor(last.created_at ?? "", last.id)
            : null,
      };
    } catch (error) {
      if (error instanceof InvalidQuery) {
        return reply.code(400).send(invalidQueryBody(error));
      }
      if (error instanceof InvalidCursor) {
        return reply.code(400).send({
          error: { code: "INVALID_CURSOR", message: error.message },
        });
      }
      throw error;
    }
  });

  app.post("/v1/fragments", async (req, reply) => {
    let idem: { key: string; fingerprint: string } | null;
    try {
      idem = idempotencyFor(req.method, "/v1/fragments", req.body, req.headers["idempotency-key"]);
    } catch (error) {
      if (error instanceof InvalidIdempotencyKey) {
        return reply.code(400).send({
          error: { code: "INVALID_IDEMPOTENCY_KEY", message: error.message },
        });
      }
      throw error;
    }
    const body = req.body as
      | { kind?: unknown; content?: string; privacy?: string }
      | null;
    // #348: the route only ever stores text. A present `kind` that is not the
    // string "text" used to be dropped on the floor, so a caller asking for
    // voice got a 201 and a text fragment. Refuse it before capture.
    const kind = body === null ? undefined : body.kind;
    if (kind !== undefined && kind !== "text") {
      return reply.code(400).send({
        error: {
          code: "UNSUPPORTED_KIND",
          message: 'only kind "text" is captured today (#190)',
        },
      });
    }
    if (!body?.content || typeof body.content !== "string") {
      return reply
        .code(400)
        .send({ error: { code: "INVALID_FRAGMENT", message: "content is required" } });
    }
    const privacy: Privacy =
      body.privacy === "team" || body.privacy === "public"
        ? body.privacy
        : "private";
    if (idem !== null) {
      const held = store.reserveIdempotency({
        key: idem.key,
        fingerprint: idem.fingerprint,
        createdAt: new Date(now()).toISOString(),
      });
      if (held.outcome === "conflict") return conflictResponse(reply);
      if (held.outcome === "in-flight") return inFlightResponse(reply);
      if (held.outcome === "replayed") return replayResponse(reply, held);
    }
    let fragment: ReturnType<typeof service.capture>;
    try {
      fragment = service.capture(body.content, { privacy, source: "api" });
    } catch (error) {
      if (idem !== null) store.releaseIdempotency(idem.key, idem.fingerprint);
      throw error;
    }
    if (idem !== null) {
      store.completeIdempotency({
        key: idem.key,
        fingerprint: idem.fingerprint,
        status: 201,
        body: JSON.stringify(fragment),
      });
    }
    return reply.code(201).send(fragment);
  });

  app.get("/v1/fragments/:id", async (req, reply) => {
    const { id } = req.params as { id: string };
    const fragment = store.getFragment(id);
    if (!fragment) {
      return reply
        .code(404)
        .send({ error: { code: "NOT_FOUND", message: `fragment not found: ${id}` } });
    }
    return fragment;
  });

  app.post("/v1/ideas", async (req, reply) => {
    let idem: { key: string; fingerprint: string } | null;
    try {
      idem = idempotencyFor(req.method, "/v1/ideas", req.body, req.headers["idempotency-key"]);
    } catch (error) {
      if (error instanceof InvalidIdempotencyKey) {
        return reply.code(400).send({
          error: { code: "INVALID_IDEMPOTENCY_KEY", message: error.message },
        });
      }
      throw error;
    }
    const body = req.body as
      | { fragment_id?: string; vertical?: string; bsl?: number }
      | null;
    if (!body?.fragment_id) {
      return reply.code(400).send({
        error: { code: "INVALID_IDEA", message: "fragment_id is required" },
      });
    }
    if (
      body.bsl !== undefined &&
      (!Number.isInteger(body.bsl) || body.bsl < 1 || body.bsl > 4)
    ) {
      return reply.code(400).send({
        error: { code: "INVALID_BSL", message: "bsl must be an integer from 1 to 4" },
      });
    }
    const vertical = body.vertical ?? igem.id;
    if (vertical !== igem.id) {
      return reply.code(400).send({
        error: { code: "UNKNOWN_VERTICAL", message: `unknown vertical: ${vertical}` },
      });
    }
    const fragmentId = body.fragment_id;
    if (idem !== null) {
      const held = store.reserveIdempotency({
        key: idem.key,
        fingerprint: idem.fingerprint,
        createdAt: new Date(now()).toISOString(),
      });
      if (held.outcome === "conflict") return conflictResponse(reply);
      if (held.outcome === "in-flight") return inFlightResponse(reply);
      if (held.outcome === "replayed") return replayResponse(reply, held);
    }
    try {
      const result = await service.develop(fragmentId, {
        teamBsl: body.bsl,
      });
      const payload = { idea: result.idea, claims: result.claims, gates: result.gates };
      if (idem !== null) {
        store.completeIdempotency({
          key: idem.key,
          fingerprint: idem.fingerprint,
          status: 201,
          body: JSON.stringify(payload),
        });
      }
      return reply.code(201).send(payload);
    } catch (error) {
      // The reservation is released only after the failure is classified, so a
      // corrected retry with the same key is a fresh attempt (4xx is not stored).
      if (idem !== null) store.releaseIdempotency(idem.key, idem.fingerprint);
      if (error instanceof BiosafetyError) {
        return reply.code(422).send({
          error: {
            code: error.code,
            message: error.message,
            details: {
              category: error.verdict.category,
              bsl: error.verdict.bsl,
            },
          },
        });
      }
      throw error;
    }
  });

  app.get("/v1/ideas/:id", async (req) => {
    const { id } = req.params as { id: string };
    const view = service.getIdeaView(id);
    return {
      idea: view.idea,
      claims: view.claims,
      gates: view.gates,
      brief: view.brief,
      constraint: view.constraint,
      blocking: view.blocking,
      next_question: view.next_question,
    };
  });

  app.get("/v1/ideas/:id/constraints", async (req) => {
    const { id } = req.params as { id: string };
    const view = service.nextQuestion(id);
    return {
      constraint: view.state,
      blocking: view.blocking,
      next_question: view.question,
    };
  });

  app.post("/v1/ideas/:id/constraints/answer", async (req, reply) => {
    const { id } = req.params as { id: string };
    const body = req.body as
      | { variable?: string; value?: unknown; confidence?: number }
      | null;
    if (!body?.variable || body.value === undefined) {
      return reply.code(400).send({
        error: {
          code: "INVALID_CONSTRAINT",
          message: "variable and value are required",
        },
      });
    }
    const confidence = body.confidence ?? 1;
    const view = service.answerConstraint(
      id,
      body.variable,
      body.value,
      confidence,
    );
    return {
      constraint: view.state,
      blocking: view.blocking,
      next_question: view.question,
    };
  });

  app.post("/v1/ideas/:id/assumptions/:assumptionId/decide", async (req, reply) => {
    const { id, assumptionId } = req.params as {
      id: string;
      assumptionId: string;
    };
    const body = req.body as { status?: string } | null;
    const status = body?.status;
    if (status !== "confirmed" && status !== "refuted") {
      return reply.code(400).send({
        error: {
          code: "INVALID_ASSUMPTION_STATUS",
          message: "status must be confirmed or refuted",
        },
      });
    }
    return service.decideAssumption(id, assumptionId, {
      refute: status === "refuted",
    });
  });

  app.post("/v1/ideas/:id/gates/:gateId/decide", async (req, reply) => {
    const { id, gateId } = req.params as { id: string; gateId: string };
    const body = req.body as { status?: string; reason?: string } | null;
    const status = body?.status;
    if (
      status !== "pass" &&
      status !== "fail" &&
      status !== "unknown" &&
      status !== "waive"
    ) {
      return reply.code(400).send({
        error: {
          code: "INVALID_GATE_STATUS",
          message: "status must be pass, fail, unknown or waive",
        },
      });
    }
    return service.decideGate(id, gateId, status, {
      reason: body?.reason ?? null,
    });
  });

  app.post("/v1/ideas/:id/brief", async (req, reply) => {
    const { id } = req.params as { id: string };
    const brief = await service.compileBrief(id);
    return reply.code(201).send(brief);
  });

  app.get("/v1/ideas/:id/brief", async (req, reply) => {
    const { id } = req.params as { id: string };
    const brief = service.getBriefView(id);
    if (!brief) {
      return reply.code(404).send({
        error: { code: "NOT_FOUND", message: `brief not found for idea: ${id}` },
      });
    }
    return brief;
  });

  app.setErrorHandler((error, _req, reply) => {
    if (error instanceof BriefValidationError) {
      return reply.code(422).send({
        error: {
          code: "BRIEF_VALIDATION_FAILED",
          message: error.message,
          details: error.issues,
        },
      });
    }
    if (error instanceof ConstraintAnswerError) {
      return reply.code(400).send({
        error: {
          code: error.code,
          message: error.message,
          details: { variable: error.variable },
        },
      });
    }
    if (error instanceof ConstraintError) {
      return reply.code(409).send({
        error: {
          code: "BLOCKING_CONSTRAINTS",
          message: "Answer the blocking constraints first.",
          details: error.variables,
        },
      });
    }
    if (error instanceof ApplicationNotFoundError) {
      return reply.code(404).send({
        error: { code: "NOT_FOUND", message: error.message },
      });
    }
    if (error instanceof ApplicationValidationError) {
      return reply.code(400).send({
        error: { code: error.code, message: error.message },
      });
    }
    if (error instanceof BudgetExceededError) {
      // Same envelope as every other refusal; the cap is not a new exit path,
      // it is a 4xx the caller retries after raising LATENT_*_BUDGET_CNY.
      return reply.code(409).send({
        error: {
          code: error.code,
          message: error.message,
          details: {
            limit: error.limit,
            requested_cny: error.requestedCny,
            cap_cny: error.capCny,
          },
        },
      });
    }
    if (error instanceof TransitionError) {
      return reply.code(409).send({ error: { code: error.code, message: error.message } });
    }
    if (error instanceof GateError) {
      return reply.code(409).send({ error: { code: error.code, message: error.message } });
    }
    return reply
      .code(500)
      .send({
        error: {
          code: "INTERNAL",
          message: error instanceof Error ? error.message : String(error),
        },
      });
  });

  return app;
}

const isMain =
  process.argv[1] !== undefined &&
  import.meta.url === pathToFileURL(process.argv[1]).href;

if (isMain) {
  const dbPath = process.env.LATENT_DB_PATH ?? "data/runtime/latent.sqlite";
  if (dbPath !== ":memory:") {
    mkdirSync(dirname(resolve(dbPath)), { recursive: true });
  }
  const store = new Store(dbPath);
  const app = buildServer({
    store,
    logger: true,
    reconstructor: reconstructorFromEnv(process.env, {
      meter: store,
      events: store,
      budget: store,
    }),
  });
  const port = Number(process.env.LATENT_PORT ?? 4310);
  app
    .listen({ port, host: "127.0.0.1" })
    .then(() => {
      console.error(`latent listening on http://127.0.0.1:${port}`);
    })
    .catch((error: unknown) => {
      console.error(error instanceof Error ? error.message : String(error));
      process.exit(1);
    });
}
