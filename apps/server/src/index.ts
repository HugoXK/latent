import { createHash } from "node:crypto";
import { mkdirSync, readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import Fastify, { type FastifyInstance, type FastifyReply } from "fastify";
import {
  ApplicationNotFoundError,
  ApplicationValidationError,
  BiosafetyError,
  DiversityError,
  BriefValidationError,
  ConstraintAnswerError,
  ConstraintError,
  GateError,
  SuggestionBook,
  IdeaOutcomeError,
  SuggestionError,
  TransitionError,
  createApplication,
} from "@latent/core";
import type { FragmentKind, IdeaStatus, PageCursor, Principal, Privacy, Suggestion } from "@latent/core";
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
import { classifyError } from "./errors.js";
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
   * Test seam for the socket ceilings. The shipped values are the defaults in
   * `buildServer`; a test that wants to see the 408 does not need to wait ten
   * seconds for it, but the defaults stay pinned by their own assertion.
   */
  timeouts?: {
    requestTimeout?: number;
    connectionTimeout?: number;
    maxRequestsPerSocket?: number;
  };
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
  "assets/lib/outcomes.js": { file: "lib/outcomes.js", type: "text/javascript; charset=utf-8" },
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
    readonly parameter: "limit" | "status" | "cursor",
    
    message: string,
  ) {
    super(message);
    this.name = "InvalidQuery";
  }
}

/** The schema's fragment kinds; the route refuses anything else by name (#190). */
const CAPTURE_KINDS = new Set(["text", "voice", "image", "link", "sketch"]);

const LIST_LIMIT_DEFAULT = 50;
const LIST_LIMIT_MAX = 200;

function invalidQueryBody(error: InvalidQuery) {
  return {
    error: {
      code: "INVALID_QUERY",
      message: error.message,
      details: { parameter: error.parameter },
    },
  };
}

/**
 * `#170`: the cursor is base64url of `created_at,id` — the position of the last
 * row a caller saw. It is opaque by intent but decoded strictly: anything that is
 * not two non-empty parts is a caller mistake, and answering it with the first
 * page would silently replay rows the caller already has.
 */
function cursorFrom(raw: unknown): PageCursor | undefined {
  if (raw === undefined) return undefined;
  if (typeof raw !== "string" || raw === "") {
    throw new InvalidQuery("cursor", "cursor must be the next_cursor from a previous page");
  }
  let decoded: string;
  try {
    decoded = Buffer.from(raw, "base64url").toString("utf8");
  } catch {
    throw new InvalidQuery("cursor", "cursor is not valid base64url");
  }
  const parts = decoded.split(",");
  const [stamp, id] = parts;
  if (
    parts.length !== 2 ||
    stamp === undefined ||
    id === undefined ||
    !/^[\w:.+-]+$/.test(stamp) ||
    !/^[A-Za-z0-9_.:-]+$/.test(id)
  ) {
    throw new InvalidQuery("cursor", "cursor does not decode to created_at,id");
  }
  return { created_at: stamp, id };
}

function encodeCursor(cursor: PageCursor): string {
  return Buffer.from(`${cursor.created_at},${cursor.id}`, "utf8").toString("base64url");
}

/** A page of `limit` rows plus the cursor of the last one; `null` means done. */
function page<T extends { id: string }>(
  rows: T[],
  limit: number,
  position: (row: T) => PageCursor,
): { items: T[]; next_cursor: string | null } {
  const items = rows.slice(0, limit);
  const last = items[items.length - 1];
  const more = rows.length > limit;
  return { items, next_cursor: more && last !== undefined ? encodeCursor(position(last)) : null };
}

/**
 * `#170` AC1: the same retry is answered from the stored response; a different
 * request under the same key is a conflict rather than a silent second write.
 * The fingerprint is over the canonical body — key order in JSON is not part of
 * what a caller asked for.
 */
function canonical(value: unknown): string {
  if (value === null || typeof value !== "object") return JSON.stringify(value) ?? "null";
  if (Array.isArray(value)) return `[${value.map(canonical).join(",")}]`;
  const entries = Object.entries(value as Record<string, unknown>)
    .filter(([, item]) => item !== undefined)
    .sort(([left], [right]) => left.localeCompare(right));
  return `{${entries.map(([key, item]) => `${JSON.stringify(key)}:${canonical(item)}`).join(",")}}`;
}

function fingerprintOf(value: unknown): string {
  return createHash("sha256").update(canonical(value)).digest("hex");
}

function idempotencyKeyFrom(headers: Record<string, unknown>): string | null {
  const raw = headers["idempotency-key"];
  const key = Array.isArray(raw) ? raw[0] : raw;
  return typeof key === "string" && key.trim() !== "" ? key.trim() : null;
}

/**
 * `docs/api.md`: one `Idempotency-Key` header per request. Node joins repeated
 * headers with `", "` before Fastify sees them, so without this check two headers
 * become one key that matches neither value, and a retry that sends the header
 * once would write a second resource (#170 review B1).
 *
 * `headersDistinct` exists on a real `IncomingMessage` only; `app.inject` gives
 * the handler a `Request` shim without it, which is why the test for this rule
 * runs against a socket. `undefined` therefore means "not a real socket", not
 * "no header": a single header still has to be read from `headers`.
 */
function repeatedIdempotencyKeyMessage(
  distinct: NodeJS.Dict<string[]> | undefined,
): string | null {
  const values = distinct?.["idempotency-key"];
  return values !== undefined && values.length > 1
    ? `send one Idempotency-Key header, not ${String(values.length)}`
    : null;
}

/** `docs/api.md`: a key is scoped to the route it was first used on (#170). */
function scopedKey(key: string | null, route: string): string | null {
  return key === null ? null : `${route}:${key}`;
}

/**
 * A key is reserved before the work it guards, not after (#170 review B1). The
 * first caller inserts `status: 0` and owns the work; a caller that finds that
 * reservation waits for the answer instead of running the same `develop` twice.
 * `409 IDEMPOTENCY_IN_PROGRESS` is the last resort if the owner outlives the wait.
 */
const IDEMPOTENCY_WAIT_MS = 5_000;
/** A key replays for a day, then its row is dropped and a retry starts over. */
const IDEMPOTENCY_TTL_MS = 24 * 60 * 60 * 1_000;

type IdempotencyStart =
  | { kind: "proceed" }
  | { kind: "replay"; status: number; body: string }
  | { kind: "conflict" }
  | { kind: "in-progress" };

async function beginIdempotent(
  store: Store,
  key: string,
  fingerprint: string,
): Promise<IdempotencyStart> {
  const reserve = () =>
    store.reserveIdempotency({
      key,
      fingerprint,
      status: 0,
      body: "",
      created_at: new Date().toISOString(),
    });
  let record = store.getIdempotency(key);
  if (record === null) {
    record = reserve();
    if (record.fingerprint !== fingerprint) return { kind: "conflict" };
    if (record.status !== 0) return { kind: "replay", status: record.status, body: record.body };
    return { kind: "proceed" };
  }
  if (Date.parse(record.created_at) < Date.now() - IDEMPOTENCY_TTL_MS) {
    store.expireIdempotency(key);
    record = null;
  }
  if (record === null) {
    const fresh = reserve();
    if (fresh.fingerprint !== fingerprint) return { kind: "conflict" };
    if (fresh.status !== 0) return { kind: "replay", status: fresh.status, body: fresh.body };
    return { kind: "proceed" };
  }
  const deadline = Date.now() + IDEMPOTENCY_WAIT_MS;
  while (record !== null && record.status === 0) {
    if (Date.now() >= deadline) return { kind: "in-progress" };
    await new Promise((resolve) => setTimeout(resolve, 25));
    record = store.getIdempotency(key);
  }
  if (record === null) {
    // The owner released the key (its work failed): this caller may take it.
    record = reserve();
    if (record.fingerprint !== fingerprint) return { kind: "conflict" };
    if (record.status !== 0) return { kind: "replay", status: record.status, body: record.body };
    return { kind: "proceed" };
  }
  if (record.fingerprint !== fingerprint) return { kind: "conflict" };
  return { kind: "replay", status: record.status, body: record.body };
}

function inProgressBody() {
  return {
    error: {
      code: "IDEMPOTENCY_IN_PROGRESS",
      message: "a request with this Idempotency-Key is still running; retry shortly",
    },
  };
}

function conflictBody(key: string) {
  return {
    error: {
      code: "IDEMPOTENCY_CONFLICT",
      message: `Idempotency-Key ${key} was first used with a different body`,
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
  // #169: a body schema validates the shape the caller sent, it does not repair
  // it. `coerceTypes` is off so `{"query": 42}` and `{"minScore": true}` reach the
  // handler as the wrong types they are and keep their named refusals instead of
  // being silently turned into a valid request.
  // #169 AC3: a request that never finishes is a 408 the caller can read, not a
  // socket held open until the process dies. Ten seconds is the ceiling for one
  // handler; five seconds is the ceiling for a client that has not sent anything.
  // `maxRequestsPerSocket` bounds keep-alive reuse, and `requestIdHeader` lets a
  // caller correlate the id its gateway already assigned.
  const app = Fastify({
    logger,
    ajv: { customOptions: { coerceTypes: false } },
    requestTimeout: options.timeouts?.requestTimeout ?? 10_000,
    connectionTimeout: options.timeouts?.connectionTimeout ?? 5_000,
    maxRequestsPerSocket: options.timeouts?.maxRequestsPerSocket ?? 1_000,
    requestIdHeader: "x-request-id",
  });
  const { store } = options;
  // Node's `requestTimeout` bounds how long a client may take to *send* a request;
  // it says nothing about how long a handler may take to answer. `#169` AC3 asks
  // for the second promise, so the deadline is enforced here and answered in the
  // same envelope as every other refusal. A handler that finishes first clears it.
  const handlerTimeout = options.timeouts?.requestTimeout ?? 10_000;
  app.addHook("onRequest", (req, reply, done) => {
    const timer = setTimeout(() => {
      if (!reply.sent) {
        void reply.code(408).send({
          error: {
            code: "REQUEST_TIMEOUT",
            message: `the request did not finish within ${String(handlerTimeout)} ms`,
          },
        });
      }
    }, handlerTimeout);
    timer.unref();
    reply.raw.once("close", () => clearTimeout(timer));
    done();
  });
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

  // #201: the state machine lives in core; the server only translates HTTP into
  // it and persists what it decided. Each audit event is written through the
  // store, so "who accepted this" is answerable from `events` alone.
  const suggestions = new SuggestionBook({
    // The book is in memory; rehydrate it from the table so a restart keeps the
    // list and `decide` still finds the row (#447 finding 1).
    initial: store.listSuggestions().map(({ edit_diff, ...row }) => ({
      ...row,
      status: row.status as Suggestion["status"],
      ...(edit_diff ? { edit_diff: edit_diff as NonNullable<Suggestion["edit_diff"]> } : {}),
    })),
    appendEvent: (event) => {
      store.appendEvent(
        event.type,
        event.suggestion_id,
        {
          idea_id: event.idea_id,
          principal_id: event.principal_id,
          principal_kind: event.principal_kind,
          ...(event.edit_diff ? { edit_diff: event.edit_diff } : {}),
        },
        event.at,
      );
    },
  });
  const persistSuggestion = (suggestion: Suggestion): void => {
    store.putSuggestion({
      id: suggestion.id,
      idea_id: suggestion.idea_id,
      kind: suggestion.kind,
      payload: suggestion.payload,
      status: suggestion.status,
      proposed_by: suggestion.proposed_by,
      decided_by: suggestion.decided_by,
      decided_at: suggestion.decided_at,
      edit_diff: suggestion.edit_diff ?? null,
      created_at: suggestion.created_at,
      updated_at: suggestion.updated_at,
    });
  };
  /** The principal is stated by the caller until #166 lands; see ADR 0061. */
  const principalFrom = (value: unknown): Principal => {
    const candidate = value as { id?: unknown; kind?: unknown } | null;
    if (
      !candidate ||
      typeof candidate.id !== "string" ||
      candidate.id.trim() === "" ||
      (candidate.kind !== "human" && candidate.kind !== "model")
    ) {
      throw new ApplicationValidationError(
        "INVALID_PRINCIPAL",
        'principal must be { id: string, kind: "human" | "model" }',
      );
    }
    return { id: candidate.id, kind: candidate.kind };
  };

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

  // #205 AC1: aggregates only — no fragment, claim or key ever reaches this
  // body, so the endpoint needs no auth. `onResponse` skips it: a scrape that
  // counts itself makes every reading depend on how often it is read.
  app.get("/metrics", async (_req, reply) =>
    reply.type("text/plain; version=0.0.4; charset=utf-8").send(metrics.render()),
  );

  // Callback style on purpose: `runWithTrace` opens an AsyncLocalStorage around
  // `done()`, so every handler and every ledger write downstream of this hook —
  // not only the one route that remembered to wrap itself — sees the id.
  app.addHook("onRequest", (req, reply, done) => {
    (req as unknown as { startedAtNs?: bigint }).startedAtNs = process.hrtime.bigint();
    const traceId = traceIdFrom(req.headers["x-request-id"]);
    (req as unknown as { traceId?: string }).traceId = traceId;
    reply.header("x-request-id", traceId);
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

  // #170 AC3: fixed window per address on the unauthenticated routes. A sliding
  // log would be more precise and cost more memory than a loop should be able to
  // spend; the contract is "sixty a minute", and a fixed window is that contract
  // stated exactly. The map is swept when it grows past a page of addresses so a
  // scanner rotating through them cannot make it the leak.
  const PUBLIC_LIMIT = 60;
  const PUBLIC_WINDOW_MS = 60_000;
  const publicWindows = new Map<string, { started: number; count: number }>();
  const PUBLIC_PREFIXES = ["/healthz", "/readyz", "/assets/", "/ui"];

  function publicRoute(url: string): boolean {
    if (url === "/" || url === "/index.html") return true;
    return PUBLIC_PREFIXES.some((prefix) => url.startsWith(prefix));
  }

  function throttle(url: string, address: string): number | null {
    const now = Date.now();
    const window = publicWindows.get(address);
    if (window === undefined || now - window.started >= PUBLIC_WINDOW_MS) {
      publicWindows.set(address, { started: now, count: 1 });
      if (publicWindows.size > 1024) {
        for (const [key, value] of publicWindows) {
          if (now - value.started >= PUBLIC_WINDOW_MS) publicWindows.delete(key);
        }
      }
      return null;
    }
    window.count += 1;
    if (window.count <= PUBLIC_LIMIT) return null;
    return Math.max(1, Math.ceil((window.started + PUBLIC_WINDOW_MS - now) / 1000));
  }

  app.addHook("onRequest", async (req, reply) => {
    const url = req.url.split("?")[0] ?? req.url;
    if (!publicRoute(url)) return;
    const retry = throttle(url, req.ip);
    if (retry === null) return;
    return reply
      .code(429)
      .header("retry-after", String(retry))
      .send({
        error: {
          code: "RATE_LIMITED",
          message: `at most ${PUBLIC_LIMIT} requests a minute per address`,
        },
      });
  });

  app.get("/healthz", async () => ({ status: "ok", version: VERSION }));
  // #170 AC4: a probe loop asks once a second, and eight `COUNT`s per probe were
  // reading the whole store to answer "is it up". One second of cache is shorter
  // than any deployment's patience and long enough that a loop costs one count.
  const READY_TTL_MS = 1_000;
  let ready: { at: number; counts: ReturnType<typeof service.counts> } | null = null;
  app.get("/readyz", async (_req, reply) => {
    const now = Date.now();
    if (ready !== null && now - ready.at < READY_TTL_MS) {
      return { status: "ok", counts: ready.counts };
    }
    try {
      const counts = service.counts();
      ready = { at: now, counts };
      return { status: "ok", counts };
    } catch (error) {
      // A store that cannot be read is exactly what the route exists to report.
      // The reason is passed through: an operator reading `503` needs the cause,
      // and it is the operator's own database message, not caller input.
      ready = null;
      const message = error instanceof Error ? error.message : String(error);
      return reply.code(503).send({ error: { code: "NOT_READY", message } });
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
  app.get("/assets/lib/outcomes.js", async (_req, reply) =>
    serveStatic(reply, "assets/lib/outcomes.js"),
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
      const cursor = cursorFrom(query.cursor);
      // One extra row tells us there is a next page without a second query.
      const rows = service.listFragments(limit + 1, cursor);
      return page(rows, limit, (fragment) => ({
        created_at: fragment.captured_at,
        id: fragment.id,
      }));
    } catch (error) {
      if (error instanceof InvalidQuery) {
        return reply.code(400).send(invalidQueryBody(error));
      }
      throw error;
    }
  });

  // #172: one read-only answer to "does the corpus support this query?".
  // Field names are the retrieval library's, so a caller cannot read one shape
  // here and a different one from `searchEvidence()`.
  app.post("/v1/retrieval/search", { schema: { body: { type: "object" } } }, async (req, reply) => {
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
      const cursor = cursorFrom(query.cursor);
      const rows = service.listIdeas({ status, limit: limit + 1, cursor });
      // The position is the idea's sort key: `updated_at` when it has one, else
      // `created_at`. Naming it after `created_at` alone would resume a different
      // order than the one a reader just saw.
      return page(rows, limit, (idea) => ({
        created_at: String(idea.updated_at ?? idea.created_at ?? ""),
        id: idea.id,
      }));
    } catch (error) {
      if (error instanceof InvalidQuery) {
        return reply.code(400).send(invalidQueryBody(error));
      }
      throw error;
    }
  });

  app.post("/v1/fragments", { schema: { body: { type: "object", required: ["content"], properties: { kind: {}, content: { type: "string", minLength: 1 }, privacy: {}, media: {}, language: {}, source: {} } } } }, async (req, reply) => {
    const body = req.body as
      | {
          kind?: unknown;
          content?: string;
          privacy?: string;
          media?: unknown;
          language?: unknown;
          source?: unknown;
        }
      | null;
    // #190 A2: the five kinds the schema has always accepted are now reachable.
    // A kind the schema does not have is refused by name rather than dropped, and
    // the application layer refuses it a second time (INVALID_KIND) if this
    // guard is ever loosened.
    const kind = body === null ? undefined : body.kind;
    if (
      kind !== undefined &&
      (typeof kind !== "string" || !CAPTURE_KINDS.has(kind))
    ) {
      return reply.code(400).send({
        error: {
          code: "INVALID_KIND",
          message: `kind must be one of ${[...CAPTURE_KINDS].join(", ")}, got ${JSON.stringify(kind)}`,
        },
      });
    }
    // #190: `media` is the sha256 the document promises, checked here so the
    // sentence in docs/api.md stays true; capture() refuses it a second time.
    if (
      body?.media !== undefined &&
      (typeof body.media !== "string" || !/^[0-9a-f]{64}$/.test(body.media))
    ) {
      return reply.code(400).send({
        error: {
          code: "INVALID_MEDIA",
          message: `media must be a lowercase hex sha256 (64 characters), got ${JSON.stringify(body.media)}`,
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
    const repeatedKey = repeatedIdempotencyKeyMessage(req.raw.headersDistinct);
    if (repeatedKey !== null) {
      return reply
        .code(400)
        .send({ error: { code: "INVALID_IDEMPOTENCY_KEY", message: repeatedKey } });
    }
    const key = idempotencyKeyFrom(req.headers as Record<string, unknown>);
    const scoped = scopedKey(key, "POST /v1/fragments");
    const fingerprint = fingerprintOf(body);
    if (scoped !== null) {
      const start = await beginIdempotent(store, scoped, fingerprint);
      if (start.kind === "conflict") return reply.code(409).send(conflictBody(key!));
      if (start.kind === "in-progress") return reply.code(409).send(inProgressBody());
      if (start.kind === "replay") {
        return reply
          .code(start.status)
          .header("idempotency-replayed", "true")
          .send(JSON.parse(start.body) as unknown);
      }
    }
    try {
      const fragment = service.capture(body.content, {
        privacy,
        source: typeof body.source === "string" ? body.source : "api",
        ...(kind === undefined ? {} : { kind: kind as FragmentKind }),
        ...(typeof body.media === "string" ? { media: body.media } : {}),
        ...(typeof body.language === "string" ? { language: body.language } : {}),
      });
      if (scoped !== null) {
        store.completeIdempotency(scoped, 201, JSON.stringify(fragment));
      }
      return reply.code(201).send(fragment);
    } catch (error) {
      // A transient write failure must not hold the key: without this, a retry
      // of the write that just failed waits out the 24-hour TTL and then gets
      // `409 IDEMPOTENCY_IN_PROGRESS` (review on #421, finding 1).
      if (scoped !== null) store.releaseIdempotency(scoped);
      throw error;
    }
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

  app.post("/v1/ideas", { schema: { body: { type: "object", required: ["fragment_id"], properties: { fragment_id: { type: "string", minLength: 1 }, vertical: {}, bsl: {} } } } }, async (req, reply) => {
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
    const repeatedKey = repeatedIdempotencyKeyMessage(req.raw.headersDistinct);
    if (repeatedKey !== null) {
      return reply
        .code(400)
        .send({ error: { code: "INVALID_IDEMPOTENCY_KEY", message: repeatedKey } });
    }
    const key = idempotencyKeyFrom(req.headers as Record<string, unknown>);
    const scoped = scopedKey(key, "POST /v1/ideas");
    const fingerprint = fingerprintOf(body);
    if (scoped !== null) {
      const start = await beginIdempotent(store, scoped, fingerprint);
      if (start.kind === "conflict") return reply.code(409).send(conflictBody(key!));
      if (start.kind === "in-progress") return reply.code(409).send(inProgressBody());
      if (start.kind === "replay") {
        return reply
          .code(start.status)
          .header("idempotency-replayed", "true")
          .send(JSON.parse(start.body) as unknown);
      }
    }
    try {
      const result = await service.develop(fragmentId, {
        teamBsl: body.bsl,
      });
      const payload = { idea: result.idea, claims: result.claims, gates: result.gates };
      if (scoped !== null) {
        store.completeIdempotency(scoped, 201, JSON.stringify(payload));
      }
      return reply.code(201).send(payload);
    } catch (error) {
      if (scoped !== null) store.releaseIdempotency(scoped);
      if (error instanceof DiversityError) {
        // The variants collapsed (#195). Nothing was written: `develop` raises
        // before the idea is stored, so a retry with better variants is safe.
        return reply.code(422).send({
          error: {
            code: error.code,
            message: error.message,
            details: { score: error.score, floor: error.floor },
          },
        });
      }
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

  app.post("/v1/ideas/:id/constraints/answer", { schema: { body: { type: "object" } } }, async (req, reply) => {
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

  app.post("/v1/ideas/:id/assumptions/:assumptionId/decide", { schema: { body: { type: "object" } } }, async (req, reply) => {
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

  app.post("/v1/ideas/:id/gates/:gateId/decide", { schema: { body: { type: "object" } } }, async (req, reply) => {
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

  app.post("/v1/ideas/:id/brief", { schema: { body: { type: ["object", "null"] } } }, async (req, reply) => {
    const { id } = req.params as { id: string };
    const brief = await service.compileBrief(id);
    return reply.code(201).send(brief);
  });


  // #203 AC1/AC5: the outcome verbs over HTTP. The caller states the principal
  // until #166; a model principal is refused by the core with 403 the same way
  // the CLI refuses it. `/brief` above is the read; these are the writes.
  app.post(
    "/v1/ideas/:id/park",
    {
      schema: {
        body: {
          type: "object",
          required: ["reason", "principal"],
          properties: { reason: { type: "string", minLength: 1 }, principal: {} },
        },
      },
    },
    async (req) => {
      const { id } = req.params as { id: string };
      const body = req.body as { reason?: unknown; principal?: unknown } | null;
      if (typeof body?.reason !== "string" || body.reason.trim() === "") {
        throw new ApplicationValidationError("INVALID_REASON", "reason is required");
      }
      const idea = service.parkIdea(id, {
        reason: body.reason,
        principal: principalFrom(body?.principal),
      });
      return { id: idea.id, status: idea.status };
    },
  );

  app.post(
    "/v1/ideas/:id/kill",
    {
      schema: {
        body: {
          type: "object",
          required: ["reason", "principal"],
          properties: { reason: { type: "string", minLength: 1 }, principal: {} },
        },
      },
    },
    async (req) => {
      const { id } = req.params as { id: string };
      const body = req.body as { reason?: unknown; principal?: unknown } | null;
      if (typeof body?.reason !== "string" || body.reason.trim() === "") {
        throw new ApplicationValidationError("INVALID_REASON", "reason is required");
      }
      const idea = service.killIdea(id, {
        reason: body.reason,
        principal: principalFrom(body?.principal),
      });
      return { id: idea.id, status: idea.status };
    },
  );

  app.post(
    "/v1/ideas/:id/revive",
    {
      schema: {
        body: {
          type: "object",
          required: ["principal"],
          properties: { principal: {} },
        },
      },
    },
    async (req) => {
      const { id } = req.params as { id: string };
      const body = req.body as { principal?: unknown } | null;
      const idea = service.reviveIdea(id, { principal: principalFrom(body?.principal) });
      return { id: idea.id, status: idea.status };
    },
  );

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

  app.post(
    "/v1/ideas/:id/suggestions",
    {
      schema: {
        body: {
          type: "object",
          required: ["kind", "payload"],
          properties: {
            kind: { type: "string", minLength: 1 },
            payload: { type: "object" },
            principal: {},
          },
        },
      },
    },
    async (req, reply) => {
    const { id } = req.params as { id: string };
    const body = req.body as
      | { kind?: unknown; payload?: unknown; principal?: unknown }
      | null;
    if (typeof body?.kind !== "string" || body.kind.trim() === "") {
      throw new ApplicationValidationError("INVALID_SUGGESTION_KIND", "kind is required");
    }
    if (typeof body.payload !== "object" || body.payload === null || Array.isArray(body.payload)) {
      throw new ApplicationValidationError(
        "INVALID_SUGGESTION_PAYLOAD",
        "payload must be an object",
      );
    }
    const suggestion = suggestions.propose({
      idea_id: id,
      kind: body.kind,
      payload: body.payload as Record<string, unknown>,
      principal: principalFrom(body.principal),
    });
    persistSuggestion(suggestion);
    return reply.code(201).send({ suggestion });
  });

  app.get("/v1/ideas/:id/suggestions", async (req) => {
    const { id } = req.params as { id: string };
    return { suggestions: suggestions.list(id) };
  });

  app.post(
    "/v1/suggestions/:id/decide",
    {
      schema: {
        body: {
          type: "object",
          required: ["decision"],
          properties: { decision: { type: "string" }, principal: {} },
        },
      },
    },
    async (req) => {
    const { id } = req.params as { id: string };
    const body = req.body as { decision?: unknown; principal?: unknown } | null;
    const decision = body?.decision;
    if (decision !== "accepted" && decision !== "rejected" && decision !== "withdrawn") {
      throw new ApplicationValidationError(
        "INVALID_SUGGESTION_DECISION",
        "decision must be accepted, rejected or withdrawn",
      );
    }
    const suggestion = suggestions.decide(id, decision, principalFrom(body?.principal));
    persistSuggestion(suggestion);
    return { suggestion };
  });

  app.post(
    "/v1/suggestions/:id/edit",
    {
      schema: {
        body: {
          type: "object",
          required: ["payload"],
          properties: { payload: { type: "object" }, principal: {} },
        },
      },
    },
    async (req) => {
    const { id } = req.params as { id: string };
    const body = req.body as { payload?: unknown; principal?: unknown } | null;
    if (typeof body?.payload !== "object" || body.payload === null || Array.isArray(body.payload)) {
      throw new ApplicationValidationError(
        "INVALID_SUGGESTION_PAYLOAD",
        "payload must be an object",
      );
    }
    const suggestion = suggestions.edit(
      id,
      body.payload as Record<string, unknown>,
      principalFrom(body?.principal),
    );
    persistSuggestion(suggestion);
    return { suggestion };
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
    if (error instanceof IdeaOutcomeError) {
      // The status the outcome verb assigned: 403 for a model that tries to
      // park/kill, 409 for an illegal edge (#203 AC1).
      return reply.code(error.status).send({
        error: { code: error.code, message: error.message },
      });
    }
    if (error instanceof SuggestionError) {
      // The status the state machine assigned: 403 for a model trying to decide,
      // 404 for an unknown id, 409 for a state conflict (#201 AC2/AC5).
      return reply.code(error.status).send({
        error: { code: error.code, message: error.message },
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
    const classified = classifyError(error, handlerTimeout);
    if (classified !== null) {
      return reply.code(classified.status).send({
        error: {
          code: classified.code,
          message: classified.message,
          ...(classified.details === undefined ? {} : { details: classified.details }),
        },
      });
    }
    // A handler that threw a plain `Error` with a 4xx `statusCode` is making a
    // deliberate refusal that no named branch above covers (#169 N1). Honouring
    // its status and words is what `errors.ts` promises when it returns `null`;
    // before this, the promise was documented and then rewritten to 500.
    const status = (error as { statusCode?: unknown }).statusCode;
    if (typeof status === "number" && status >= 400 && status < 500) {
      const code = (error as { code?: unknown }).code;
      const message = error instanceof Error ? error.message : "";
      return reply.code(status).send({
        error: {
          code: typeof code === "string" && code !== "" ? code : "INVALID_INPUT",
          message: message === "" ? "request not accepted" : message,
        },
      });
    }
    return reply.code(500).send({ error: { code: "INTERNAL", message: "internal error" } });
  });

  return app;
}

/**
 * `#169` AC4: a deploy sends SIGTERM and expects the in-flight request to finish,
 * then an orderly close. Without this the SQLite handle is dropped mid-write.
 * Exported so the test can spawn a process that installs the same handlers the
 * entry installs, rather than a copy of them.
 */
export function installShutdownHandlers(
  app: FastifyInstance,
  store: { close(): void },
): void {
  let closing = false;
  const shutdown = (signal: string): void => {
    if (closing) return;
    closing = true;
    console.error(`latent shutting down on ${signal}`);
    void app
      .close()
      .then(() => {
        store.close();
        process.exit(0);
      })
      .catch((error: unknown) => {
        console.error(error instanceof Error ? error.message : String(error));
        process.exit(1);
      });
  };
  process.on("SIGTERM", () => shutdown("SIGTERM"));
  process.on("SIGINT", () => shutdown("SIGINT"));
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

  installShutdownHandlers(app, store);
}
