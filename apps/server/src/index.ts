import { createHash, randomUUID } from "node:crypto";
import { mkdirSync, readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import Fastify, {
  type FastifyError,
  type FastifyInstance,
  type FastifyReply,
  type FastifyRequest,
} from "fastify";
import {
  ApplicationNotFoundError,
  ApplicationValidationError,
  AdmissionError,
  BiosafetyError,
  ClaimSourceError,
  DiversityError,
  BriefValidationError,
  ConstraintAnswerError,
  ConstraintError,
  GateError,
  PromotionError,
  SuggestionBook,
  IdeaOutcomeError,
  SuggestionError,
  SchemaValidationError,
  TransitionError,
  assertAdmission,
  calibrationFromOutcomes,
  createApplication,
  deciderOf,
  observationsFromOutcomes,
  questionPriors,
  resolvePrincipal,
  questionApplies,
  spanHash,
} from "@latent/core";
import type {
  AdmissionResult,
  ConstraintState,
  ExistenceProvider,
  FragmentKind,
  IdeaStatus,
  Outcome,
  PageCursor,
  Principal,
  PrincipalRef,
  Privacy,
  Suggestion,
} from "@latent/core";
import {
  BudgetExceededError,
  MIN_ROOT_SECRET_LENGTH,
  TemplateReconstructor,
  reconstructorFromEnv,
  runtimeFromEnv,
  verifyJobCallback,
} from "@latent/adapters";
import { JobRunner } from "./job-runner.js";
import { JobError, Store, StoreCalibrator } from "@latent/store";
import type { JobStatus } from "@latent/store";
import { buildStoreIndex } from "@latent/retrieval";
import type { LocalRetrievalIndex } from "@latent/retrieval";
import { igem } from "@latent/vertical-igem";
import {
  componentTable,
  renderComponentTableMarkdown,
  simulateTimeline,
} from "@latent/vertical-igem";
import type { ComponentInput } from "@latent/vertical-igem";
import { research } from "@latent/vertical-research";
import { startup } from "@latent/vertical-startup";
import { grant } from "@latent/vertical-grant";
import type { Reconstructor, VerticalPack } from "@latent/core";
import { classifyError } from "./errors.js";
import { AuthError, configuredAuthToken, resolveAuthFromEnv, installAuth } from "./auth.js";
import type { AuthOption } from "./auth.js";
import { createMetrics } from "./metrics.js";
import type { Metrics } from "./metrics.js";
import { runWithTrace, traceAwareStore, traceIdFrom } from "./trace.js";
import { loggerOptions, resolveLogLevel } from "./logging.js";
import type { LogSink } from "./logging.js";
import type { FastifyServerOptions } from "fastify";
import rateLimit from "@fastify/rate-limit";

/**
 * `#183`: `@fastify/rate-limit` throws whatever `errorResponseBuilder` returns, so
 * the refusal has to be a real error that the app's handler can recognise. A plain
 * `{error: {...}}` object became `500 INTERNAL` -- the test caught it as a 500 where
 * a 429 belonged.
 */
class CallbackRateLimitedError extends Error {
  readonly statusCode = 429;
  readonly code = "CALLBACK_RATE_LIMITED";

  constructor(
    message: string,
    readonly retryAfterSeconds: number,
  ) {
    super(message);
    this.name = "CallbackRateLimitedError";
  }
}

export interface ServerOptions {
  store: Store;
  /**
   * `#165`: the owner every request reads and writes as. Resolved from the
   * environment when absent, so a test can pin it without touching `process.env`.
   */
  principal?: Principal;
  logger?: boolean;
  reconstructor?: Reconstructor;
  /** Injected so a test can read the registry it served from. */
  metrics?: Metrics;
  /** Label for `model_calls_total`; the reconstructor does not expose one. */
  modelProvider?: string;
  /**
   * `#665`: the model identifier a person configured, for the read-only
   * `/v1/runtime` report. The reconstructor keeps it private; the entry point
   * already has the environment value. Never a key or a base URL.
   */
  modelName?: string | null;
  /**
   * `#665`: the model reconstructor is serving recorded responses, not a live
   * call. The runtime report must say so, and the console must not draw a plain
   * model badge over canned readings.
   */
  modelReplay?: boolean;
  /** `#782`: optional external-object check; tests inject, shipped default absent. */
  existence?: ExistenceProvider;
  /** Every selectable vertical pack. The iGEM pack is the default. */
  verticals?: VerticalPack[];
  /**
   * Hostnames a public deployment answers to, in addition to loopback. The
   * check is on the `Host` header, so a DNS-rebinding request that arrives at
   * the loopback address with a foreign host is refused even when no proxy is
   * in front. Empty means loopback only.
   */
  allowedHosts?: string[];
  /**
   * Trust `X-Forwarded-For` for rate limiting. Only enable behind a proxy that
   * overwrites the header; otherwise a caller can choose its own bucket.
   */
  trustProxy?: boolean;
  /** Test seam: collect the log lines this server writes. */
  logStream?: LogSink;
  /**
   * `#183`: the root secret a callback is signed with. Read from
   * `LATENT_CALLBACK_SECRET` when a test does not pass one. Absent is a 503, not
   * an unverified accept: a route that cannot check a signature must not act on
   * one, and a default secret would be the same as no signature at all.
   */
  callbackSecret?: string;
  /**
   * `#183`: the key ids a callback may name. The root secret derives one job
   * secret per key id, so an unknown id is a typo'd signer, not a new key: it is
   * refused rather than quietly derived. Rotation adds ids here.
   */
  callbackKeyIds?: readonly string[];
  /**
   * `#781`: the previous root secret and its key id, accepted during a rotation
   * window. Empty or absent means no previous key, never an empty secret.
   */
  callbackPreviousSecret?: string;
  /** Key id of the previous root secret; defaults to `v0` (env `LATENT_CALLBACK_PREVIOUS_KID`). */
  callbackPreviousKeyId?: string;
  /**
   * `#183`: the callback route is reachable without credentials, so it is also
   * the cheapest place to make the server do HMAC work. CodeQL flagged the first
   * version (`js/missing-rate-limiting`, high) and it was right: the window is
   * per client, enforced by `@fastify/rate-limit` so the window is a plugin
   * concern rather than a bespoke map, and the test shortens the window instead of
   * sleeping a minute.
   */
  callbackRateLimit?: { max: number; windowMs: number };
  /**
   * `#164`: identity before permission. Omitted is a refusal, `"off"` is the
   * explicit audited local opt-out, and a token config installs the gate.
   */
  auth?: AuthOption;
  /** Recorded in the `auth.disabled` audit event; the entry point knows them. */
  host?: string;
  port?: number;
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
/** The directory holding `pnpm-workspace.yaml`; both `src` and `dist` land three up (`#539`). */
const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../../..");
/** The packs a fresh server serves. iGEM stays first because it is the default. */
export const VERTICAL_PACKS: VerticalPack[] = [igem, research, startup, grant];
const WEB_CSP =
  "default-src 'self'; connect-src 'self'; img-src 'self' data:; " +
  "style-src 'self'; script-src 'self'; base-uri 'none'; form-action 'none'";
const STATIC_ROUTES: Record<string, { file: string; type: string }> = {
  "index.html": { file: "index.html", type: "text/html; charset=utf-8" },
  "assets/boot.js": { file: "boot.js", type: "text/javascript; charset=utf-8" },
  "assets/app.js": { file: "app.js", type: "text/javascript; charset=utf-8" },
  "assets/lib/render.js": { file: "lib/render.js", type: "text/javascript; charset=utf-8" },
  "assets/lib/i18n.js": { file: "lib/i18n.js", type: "text/javascript; charset=utf-8" },
  "assets/lib/outcomes.js": { file: "lib/outcomes.js", type: "text/javascript; charset=utf-8" },
  "assets/style.css": { file: "style.css", type: "text/css; charset=utf-8" },
  "assets/favicon.svg": { file: "favicon.svg", type: "image/svg+xml" },
};
function hostnameOf(host: string | undefined): string | null {
  if (!host) return null;
  if (host.startsWith("[")) {
    const end = host.indexOf("]");
    return end > 0 ? host.slice(1, end) : null;
  }
  return host.split(":")[0] ?? null;
}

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

/** `#575`: the six states the queue machine defines, in the order a reader sees them. */
const JOB_STATUSES = [
  "queued",
  "running",
  "paused",
  "done",
  "failed",
  "cancelled",
] as const;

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

/**
 * `#575`: the job list pages on `(updated_at, id)`, so its cursor carries that
 * pair rather than the idea page's `created_at`. Decoding stays strict for the
 * same reason: a malformed cursor that silently restarts at page one replays
 * rows the caller already saw.
 */
function jobCursorFrom(raw: unknown): { updated_at: string; id: string } | undefined {
  if (raw === undefined) return undefined;
  if (typeof raw !== "string" || raw === "") {
    throw new InvalidQuery("cursor", "before must be the next_cursor from a previous page");
  }
  const decoded = Buffer.from(raw, "base64url").toString("utf8");
  const parts = decoded.split(",");
  const [stamp, id] = parts;
  if (
    parts.length !== 2 ||
    stamp === undefined ||
    id === undefined ||
    !/^[\w:.+-]+$/.test(stamp) ||
    !/^[A-Za-z0-9_.:-]+$/.test(id)
  ) {
    throw new InvalidQuery("cursor", "before does not decode to updated_at,id");
  }
  return { updated_at: stamp, id };
}

/**
 * A page of `limit` rows plus the cursor of the last one; `null` means done.
 * `more` is passed when the caller already knows whether another row exists —
 * `#575`'s job page has to learn that inside the store's clamp, because a probe
 * of `limit + 1` does not survive a 200-row ceiling.
 */
function page<T extends { id: string }>(
  rows: T[],
  limit: number,
  position: (row: T) => PageCursor,
  more: boolean = rows.length > limit,
): { items: T[]; next_cursor: string | null } {
  const items = rows.slice(0, limit);
  const last = items[items.length - 1];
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
  // #164 AC7: no token and no opt-out is not a warning in a log line. The
  // process must not build a server it would then listen on anonymously.
  if (options.auth === undefined) {
    throw new AuthError(
      "AUTH_NOT_CONFIGURED",
      "no bearer token configured: set LATENT_AUTH_TOKEN, LATENT_AUTH_TOKEN_FILE or LATENT_AUTH=off",
    );
  }
  const principal = options.principal ?? resolvePrincipal(process.env);

  /**
   * `#167` — one gate in front of every route that takes scientific text. A
   * refusal is content-free: the category, BSL and policy version go out, the
   * matched text does not. An override is recorded once per admission and only
   * ever reaches here for a human principal (`assertAdmission` refuses an agent).
   */
  const runAdmission = (
    text: string,
    teamBsl: number,
    subject: string,
  ):
    | { ok: true }
    | { ok: false; status: number; body: unknown } => {
    let result: AdmissionResult;
    try {
      result = assertAdmission(text, {
        team_bsl: teamBsl,
        principal,
        env: process.env,
      });
    } catch (error) {
      if (error instanceof BiosafetyError) {
        return {
          ok: false,
          status: 422,
          body: {
            error: {
              code: error.code,
              message: error.message,
              details: {
                category: error.verdict.category,
                bsl: error.verdict.bsl,
                reason: error.verdict.reason,
                policy_version: error.verdict.policy_version,
              },
            },
          },
        };
      }
      if (error instanceof AdmissionError) {
        return {
          ok: false,
          status: 403,
          body: {
            error: {
              code: error.code,
              message: error.message,
              details: { policy_version: error.policy_version },
            },
          },
        };
      }
      throw error;
    }
    if (result.overridden) {
      options.store.appendEvent("biosafety.override", subject, principal.ownerId, {
        principal_id: result.principal_id,
        principal_kind: result.principal_kind,
        reason: "LATENT_BIOSAFETY=off",
        policy_version: result.policy_version,
      });
    }
    return { ok: true };
  };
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
    // Behind a reverse proxy `X-Forwarded-For` is the only honest client
    // address. It is opt-in because an untrusted caller can set the header and
    // choose its own rate-limit bucket.
    trustProxy:
      options.trustProxy ??
      ((process.env.LATENT_TRUST_PROXY ?? "").toLowerCase() === "true"),
    ajv: { customOptions: { coerceTypes: false } },
    requestTimeout: options.timeouts?.requestTimeout ?? 10_000,
    connectionTimeout: options.timeouts?.connectionTimeout ?? 5_000,
    maxRequestsPerSocket: options.timeouts?.maxRequestsPerSocket ?? 1_000,
    requestIdHeader: "x-request-id", frameworkErrors: frameworkErrorHandler,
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
  // `#665`: an injected reconstructor is not the template engine, and the
  // `model_calls_total` label plus the console badge must say so. Without an
  // explicit provider, infer it from what the entry point actually wired.
  const provider =
    options.modelProvider ?? (options.reconstructor ? "custom" : "template");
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
  // One registry for every caller in this server: the application, the
  // public metadata route, develop validation and the plan projection must
  // agree on what a vertical id means. iGEM is always present because it is
  // the application default.
  const registry = new Map<string, VerticalPack>();
  for (const pack of [igem, ...(options.verticals ?? VERTICAL_PACKS)]) {
    registry.set(pack.id, pack);
  }
  const verticalPacks = [...registry.values()];

  const service = createApplication({
    store: traceAwareStore(store),
    reconstructor,
    vertical: igem,
    principal,
    verticals: verticalPacks, ...(options.existence ? { existence: options.existence } : {}),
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
        principal.ownerId,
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
  /** The stated principal is the only source when `auth: "off"`; #581 binds the rest. */
  const principalFrom = (value: unknown): PrincipalRef => {
    const candidate = value as { id?: unknown; kind?: unknown } | null;
    if (
      !candidate ||
      typeof candidate.id !== "string" ||
      candidate.id.trim() === "" ||
      (candidate.kind !== "human" &&
        candidate.kind !== "agent" &&
        candidate.kind !== "service")
    ) {
      throw new ApplicationValidationError(
        "INVALID_PRINCIPAL",
        'principal must be { id: string, kind: "human" | "agent" | "service" }',
      );
    }
    return { id: candidate.id, kind: candidate.kind };
  };
  /**
   * `#630`: the write identity for the gate decision and the two claim write
   * routes. With a token, `principalFor` binds the body to it (mismatch 403,
   * malformed 400). In `auth: "off"` there is no token principal, so an absent
   * body principal falls back to the deployment principal — the local UI calls
   * these routes without naming one — while a body that does name a principal
   * is still parsed and used.
   */
  const requestPrincipal = (req: unknown, stated: unknown): PrincipalRef =>
    principalFor(
      req,
      stated ?? ((req as { principal?: Principal }).principal === undefined ? principal : undefined),
      principalFrom,
    );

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
    const built = await buildStoreIndex(store, principal.ownerId);
    if (built.index === null) return { index: null, truncated: false };
    retrievalIndex = { index: built.index, truncated: built.truncated };
    return retrievalIndex;
  };

  // #205 AC1: aggregates only — no fragment, claim or key ever reaches this
  // body, so the endpoint needs no auth. It is still a public route, so the
  // sixty-a-minute budget below covers it (`docs/api.md`). `onResponse` skips
  // it: a scrape that counts itself makes every reading depend on how often it
  // is read.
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
    // `/metrics` is exact, unlike the prefix entries: `/metricsfoo` is not a
    // route and must not inherit the public budget.
    if (url === "/" || url === "/index.html" || url === "/metrics") return true;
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

  // A public deployment names the hosts it answers to. The check is deliberately
  // on the `Host` header, not on the bind address: a reverse proxy terminates TLS
  // and forwards to loopback, and a DNS-rebinding request also arrives at
  // loopback while carrying a foreign Host. Loopback is always allowed so local
  // development and the existing tests keep working.
  const configuredHosts = (
    options.allowedHosts ??
    (process.env.LATENT_ALLOWED_HOSTS ?? "").split(",")
  )
    .map((host) => host.trim().toLowerCase())
    .filter((host) => host.length > 0);
  const allowedHosts = new Set([
    "127.0.0.1",
    "localhost",
    "::1",
    ...configuredHosts,
  ]);
  app.addHook("onRequest", async (req, reply) => {
    const name = hostnameOf(req.headers.host);
    if (name === null || allowedHosts.has(name.toLowerCase())) return;
    return reply.code(421).send({
      error: {
        code: "HOST_NOT_ALLOWED",
        message:
          "this server does not answer to that host; set LATENT_ALLOWED_HOSTS or use the configured origin",
      },
    });
  });

  // #164: the gate is installed after the public throttle and before the first
  // route. A public route is skipped inside `installAuth`; an unmatched path is
  // left to Fastify's 404; a disabled server writes one audited opt-out event.
  if (options.auth === "off") {
    store.appendEvent(
      "auth.disabled",
      "auth",
      principal.ownerId,
      {
        mode: "local-optout",
        host: options.host ?? "127.0.0.1",
        port: options.port ?? Number(process.env.LATENT_PORT ?? 4310),
      },
    );
  } else {
    installAuth(app, store, options.auth);
  }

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

  registerConsole(app);
  app.get("/account", async () => ({ local: options.auth === "off" }));

  app.get("/v1/verticals", async () => {
    const packs = verticalPacks;
    return {
      items: packs.map((pack) => ({
        id: pack.id,
        name: pack.name,
        description: pack.description ?? null,
        evidence_scale: pack.evidenceScale ?? [],
        rules: pack.rules ?? null,
        variables: pack.variables.length,
        questions: pack.questions.length,
        gates: pack.gates.length,
        brief_template: pack.briefTemplate,
      })),
    };
  });

  // `#665`: the console must be able to say what produced a reading. The
  // template engine is deliberately honest enough to be the default in tests,
  // but a person reading a brief is entitled to know that its three "readings"
  // are scaffolds and its confidence values are placeholders. This route never
  // returns a key, a base URL or any other part of the provider credential.
  app.get("/v1/runtime", async () => {
    const mode =
      provider === "template"
        ? "template"
        : provider === "model"
          ? "model"
          : "custom";
    const replay = mode === "model" && options.modelReplay === true;
    return {
      version: VERSION,
      engine: {
        mode,
        model:
          mode === "model"
            ? (options.modelName ?? (replay ? "replay-model" : null))
            : null,
        replay,
        scaffolding: mode === "template" || replay,
      },
      auth: { mode: options.auth === "off" ? "off" : "token" },
    };
  });

  // The iGEM component planner is a pure calculation over a caller-supplied
  // table. It writes nothing and refuses an empty table, so a console worksheet
  // and the CLI get the same decision for the same evidence grade.
  app.post(
    "/v1/verticals/igem/components",
    { schema: { body: { type: "object", required: ["components"] } } },
    async (req, reply) => {
      const body = req.body as { components?: unknown } | null;
      if (!Array.isArray(body?.components) || body.components.length === 0) {
        return reply.code(400).send({
          error: {
            code: "INVALID_COMPONENTS",
            message: "components must be a non-empty array",
          },
        });
      }
      const components: ComponentInput[] = [];
      for (const [index, raw] of body.components.entries()) {
        const item = raw as Partial<ComponentInput> | null;
        if (
          !item ||
          typeof item.name !== "string" ||
          item.name.trim() === "" ||
          typeof item.source !== "string" ||
          item.source.trim() === ""
        ) {
          return reply.code(400).send({
            error: {
              code: "INVALID_COMPONENT",
              message: `components[${index}] needs a name and a source`,
            },
          });
        }
        if (item.grade !== "A" && item.grade !== "B" && item.grade !== "C") {
          return reply.code(400).send({
            error: {
              code: "INVALID_COMPONENT_GRADE",
              message: `components[${index}].grade must be A, B or C`,
            },
          });
        }
        components.push({
          id:
            typeof item.id === "string" && item.id.trim() !== ""
              ? item.id
              : `component_${index + 1}`,
          name: item.name.trim(),
          source: item.source.trim(),
          grade: item.grade,
          ...(typeof item.host === "string" ? { host: item.host } : {}),
          ...(typeof item.function === "string" ? { function: item.function } : {}),
          ...(typeof item.length_bp === "number" && Number.isFinite(item.length_bp)
            ? { length_bp: item.length_bp }
            : {}),
          ...(Array.isArray(item.needs)
            ? { needs: item.needs.filter((need): need is string => typeof need === "string") }
            : {}),
        });
      }
      const table = componentTable(components);
      return { table, markdown: renderComponentTableMarkdown(table) };
    },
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
    // The transaction callback below loses property narrowing on `body`.
    const content = body.content;
    const admitted = runAdmission(content, 2, "capture");
    if (!admitted.ok) return reply.code(admitted.status).send(admitted.body);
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
      // `#745`: capture, its event and the idempotency answer are one commit;
      // a completion throw rolls the fragment back and the catch releases the key.
      const fragment = store.transaction(() => {
        const captured = service.capture(content, {
          privacy,
          source: typeof body.source === "string" ? body.source : "api",
          ...(kind === undefined ? {} : { kind: kind as FragmentKind }),
          ...(typeof body.media === "string" ? { media: body.media } : {}),
          ...(typeof body.language === "string" ? { language: body.language } : {}),
        });
        if (scoped !== null) {
          store.completeIdempotency(scoped, 201, JSON.stringify(captured));
        }
        return captured;
      });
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
    const fragment = store.getFragment(id, principal.ownerId);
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
    const packs = verticalPacks;
    if (!packs.some((pack) => pack.id === vertical)) {
      return reply.code(400).send({
        error: {
          code: "UNKNOWN_VERTICAL",
          message: `unknown vertical: ${vertical}; known: ${packs.map((pack) => pack.id).join(", ")}`,
        },
      });
    }
    const fragmentId = body.fragment_id;
    const existingFragment = options.store.getFragment(fragmentId, principal.ownerId);
    if (existingFragment !== null) {
      const admitted = runAdmission(existingFragment.content, body.bsl ?? 2, fragmentId);
      if (!admitted.ok) return reply.code(admitted.status).send(admitted.body);
    }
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
        vertical,
        // `#745`: complete the idempotency answer inside `develop`'s durable
        // commit, so a completion throw rolls the idea rows back. The payload
        // must match the replay body exactly.
        afterWrites: (written) => {
          if (scoped !== null) {
            store.completeIdempotency(
              scoped,
              201,
              JSON.stringify({ idea: written.idea, claims: written.claims, gates: written.gates }),
            );
          }
        },
      });
      const payload = { idea: result.idea, claims: result.claims, gates: result.gates };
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
              reason: error.verdict.reason,
              policy_version: error.verdict.policy_version,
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
      readiness: view.readiness,
    };
  });

  app.get("/v1/ideas/:id/constraints", async (req) => {
    const { id } = req.params as { id: string };
    const view = service.nextQuestion(id);
    return {
      constraint: view.state,
      blocking: view.blocking,
      next_question: view.question,
      questions: view.questions,
      priors: view.priors,
    };
  });

  // A vertical-aware planning projection. It is read-only and explicitly
  // illustrative: the iGEM timeline is a template simulated with the team's
  // calendar answer, not a forecast derived from a real season. Everything else
  // (answers, unanswered prompts, pack rules) is the recorded state.
  app.get("/v1/ideas/:id/plan", async (req, reply) => {
    const { id } = req.params as { id: string };
    const view = service.getIdeaView(id);
    const pack = verticalPacks.find(
      (candidate) => candidate.id === (view.idea.vertical ?? igem.id),
    );
    if (!pack) {
      return reply.code(404).send({
        error: {
          code: "UNKNOWN_VERTICAL",
          message: `the idea names a pack this server does not serve: ${view.idea.vertical ?? "unknown"}`,
        },
      });
    }
    const answered = pack.questions
      .filter((question) => view.constraint.variables[question.variable] !== undefined)
      .map((question) => ({
        variable: question.variable,
        prompt: question.prompt,
        value: view.constraint.variables[question.variable]?.value ?? null,
        confidence: view.constraint.variables[question.variable]?.confidence ?? null,
      }));
    const answeredVariables = new Set(answered.map((entry) => entry.variable));
    const unanswered = pack.questions
      .filter(
        (question) =>
          !answeredVariables.has(question.variable) &&
          questionApplies(question, view.constraint),
      )
      .map((question) => ({
        variable: question.variable,
        prompt: question.prompt,
        blocking: question.blocking === true,
      }));

    let timeline: ReturnType<typeof simulateTimeline> | null = null;
    if (pack.id === "igem") {
      const summer = view.constraint.variables["time.summer_weeks"]?.value;
      const summerWeeks =
        typeof summer === "number" && Number.isFinite(summer) && summer > 0
          ? summer
          : 8;
      try {
        timeline = simulateTimeline({
          // The template from `verticals/igem/brief.md`: build, characterise,
          // real sample. It is a planning baseline, not an estimate for a
          // named project.
          tasks: [
            { id: "build", name: "Build", min_weeks: 1, likely_weeks: 2, max_weeks: 3 },
            { id: "characterise", name: "Characterise", min_weeks: 2, likely_weeks: 3, max_weeks: 5, depends_on: ["build"] },
            { id: "sample", name: "Real sample", min_weeks: 2, likely_weeks: 3, max_weeks: 5, depends_on: ["characterise"] },
          ],
          calendar: { summer_full_weeks: summerWeeks },
          runs: 2000,
          seed: 1,
        });
      } catch {
        timeline = null;
      }
    }

    return {
      idea_id: id,
      vertical: pack.id,
      pack: {
        id: pack.id,
        name: pack.name,
        description: pack.description ?? null,
        evidence_scale: pack.evidenceScale ?? [],
        rules: pack.rules ?? null,
      },
      answers: answered,
      unanswered,
      blocking: view.blocking,
      readiness: view.readiness,
      next_question: view.next_question,
      timeline,
      // A plan derived from a template is never a claim about a real project.
      illustrative: timeline !== null,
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
    const answerText =
      typeof body.value === "string" ? body.value : JSON.stringify(body.value ?? "");
    const admitted = runAdmission(answerText, 2, id);
    if (!admitted.ok) return reply.code(admitted.status).send(admitted.body);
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
    const body = req.body as {
      status?: string;
      reason?: string;
      approval_id?: string;
      principal?: unknown;
    } | null;
    const status = body?.status;
    if (
      body?.reason !== null &&
      body?.reason !== undefined &&
      typeof body.reason !== "string"
    ) {
      // `#551`: the waiver branch calls `reason.trim()`, so anything else raised a
      // `TypeError` and read as `500 INTERNAL`. Refused here, beside `park`/`kill`,
      // so no gate row is written and no `gate.decided` event is appended.
      throw new ApplicationValidationError("INVALID_REASON", "reason must be a string");
    }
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
      // `#166`: the human approval record behind a waiver. The status is read
      // from the body by this route; since `#630` the principal is the token's
      // (or the deployment's when `auth` is off), and a body that names a
      // different one is refused before the gate is touched.
      approval_id: typeof body?.approval_id === "string" ? body.approval_id : null,
      principal: requestPrincipal(req, body?.principal),
    });
  });

  app.post("/v1/ideas/:id/promote", { schema: { body: { type: ["object", "null"] } } }, async (req, reply) => {
    const { id } = req.params as { id: string };
    const body = req.body as
      | { mode?: string; reason?: string; actor?: { kind?: string; id?: string } }
      | null;
    const mode = body?.mode ?? "gates";
    if (mode !== "gates" && mode !== "waiver") {
      return reply.code(400).send({
        error: {
          code: "INVALID_PROMOTION_MODE",
          message: "mode must be gates or waiver",
        },
      });
    }
    // `#158`/ADR 0102: the actor is the *authenticated* caller, never a request
    // field. The token principal installed by `installAuth` wins over the
    // deployment principal. A body that claims a different kind is refused
    // instead of silently recorded, so a `service`/`agent` token cannot label
    // its own waiver "human" and take the idea to viable.
    const caller =
      (req as FastifyRequest & { principal?: Principal }).principal ?? principal;
    const actorKind = deciderOf(caller.kind);
    const claimed = body?.actor?.kind;
    if (claimed !== undefined && claimed !== actorKind) {
      return reply.code(400).send({
        error: {
          code: "ACTOR_KIND_MISMATCH",
          message: `actor.kind must match the authenticated principal (${actorKind}) or be omitted`,
        },
      });
    }
    // The route is the same entry point as the CLI, and the refusal names the
    // rule (`NOT_PROMOTABLE`) instead of a generic conflict. The body never
    // decides a gate; a waiver carries the operator's reason under the
    // principal's own kind and id.
    const idea = service.promote(id, {
      mode,
      reason: body?.reason ?? null,
      actor: { kind: actorKind, id: caller.id },
    });
    return reply.code(200).send(idea);
  });

  app.post("/v1/ideas/:id/brief", { schema: { body: { type: ["object", "null"] } } }, async (req, reply) => {
    const { id } = req.params as { id: string };
    const idea = options.store.getIdea(id, principal.ownerId);
    if (idea !== null) {
      const text = [
        idea.title,
        idea.one_liner,
        ...idea.hypotheses.map((hypothesis) => hypothesis.statement),
        ...idea.assumptions.map((assumption) => assumption.statement),
      ].join("\n");
      const admitted = runAdmission(text, 2, id);
      if (!admitted.ok) return reply.code(admitted.status).send(admitted.body);
    }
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
        principal: principalFor(req, body?.principal, principalFrom),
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
        principal: principalFor(req, body?.principal, principalFrom),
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
      const idea = service.reviveIdea(id, { principal: principalFor(req, body?.principal, principalFrom) });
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

  // The only path that makes `verified` reachable: `develop` creates claims
  // with no sources and the verifier only demotes. A supporting span promotes
  // when a snapshot binds it; a vetoing span demotes to `contradicted`.
  app.post(
    "/v1/ideas/:id/claims/:claimId/sources",
    { schema: { body: { type: "object" } } },
    async (req, reply) => {
      const { id, claimId } = req.params as { id: string; claimId: string };
      const body = req.body as
        | {
            kind?: unknown;
            url?: unknown;
            title?: unknown;
            span?: unknown;
            content?: unknown;
            snapshot_hash?: unknown;
            accessed_at?: unknown;
            principal?: unknown;
          }
        | null;
      if (
        body === null ||
        typeof body.kind !== "string" ||
        typeof body.url !== "string"
      ) {
        return reply.code(400).send({
          error: {
            code: "INVALID_SOURCE",
            message: "kind and url are required strings",
          },
        });
      }
      for (const key of [
        "title",
        "span",
        "content",
        "snapshot_hash",
        "accessed_at",
      ] as const) {
        const value = body[key];
        if (value !== undefined && value !== null && typeof value !== "string") {
          return reply.code(400).send({
            error: {
              code: "INVALID_SOURCE",
              message: `${key} must be a string when present`,
            },
          });
        }
      }
      const input: Parameters<typeof service.attachClaimSource>[2] = {
        kind: body.kind,
        url: body.url,
      };
      if (typeof body.title === "string" || body.title === null) {
        input.title = body.title;
      }
      if (typeof body.span === "string" || body.span === null) {
        input.span = body.span;
      }
      if (typeof body.content === "string") input.content = body.content;
      if (typeof body.snapshot_hash === "string" || body.snapshot_hash === null) {
        input.snapshot_hash = body.snapshot_hash;
      }
      if (typeof body.accessed_at === "string" || body.accessed_at === null) {
        input.accessed_at = body.accessed_at;
      }
      // `#630`: claim writes carry no actor field, so binding the route is the
      // whole check here: a token caller whose body names another principal is
      // refused before the source is attached, and a malformed one is a 400.
      requestPrincipal(req, body.principal);
      const result = await service.attachClaimSource(id, claimId, input);
      return reply.code(200).send(result);
    },
  );

  app.post(
    "/v1/ideas/:id/claims/:claimId/verify",
    { schema: { body: { type: ["object", "null"] } } },
    async (req) => {
      const { id, claimId } = req.params as { id: string; claimId: string };
      // `#630`: same binding as the attach route; the re-judge itself records
      // no actor, so the check is the request-level identity rule.
      requestPrincipal(req, (req.body as { principal?: unknown } | null)?.principal);
      return service.rejudgeClaim(id, claimId);
    },
  );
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
    // #775: a suggestion is a child of an idea. Validate the idea under the
    // deployment owner before the state machine opens a proposal, so a missing
    // or foreign parent writes no suggestion and emits no audit event.
    const proposer = principalFor(req, body.principal, principalFrom);
    requireIdea(store, id, principal.ownerId);
    const suggestion = suggestions.propose({
      idea_id: id,
      kind: body.kind,
      payload: body.payload as Record<string, unknown>,
      principal: proposer,
    });
    persistSuggestion(suggestion);
    return reply.code(201).send({ suggestion });
  });

  app.get("/v1/ideas/:id/suggestions", async (req) => {
    const { id } = req.params as { id: string };
    // #775: the list is owner-scoped through the parent idea, never by the
    // unowned child rows alone.
    requireIdea(store, id, principal.ownerId);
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
    // #775: resolve the actor once, then check the suggestion's parent idea
    // before the state machine can write or append an audit event. An unknown
    // suggestion falls through to the book's existing 404.
    const decider = principalFor(req, body?.principal, principalFrom);
    const row = store.getSuggestion(id);
    if (row !== null && store.getIdea(row.idea_id, principal.ownerId) === null) {
      throw new ApplicationNotFoundError("idea", row.idea_id);
    }
    const suggestion = suggestions.decide(id, decision, decider);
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
    // #775: same parent-idea fence as decide; the book is never called for a
    // suggestion whose idea is missing or belongs to another owner.
    const editor = principalFor(req, body?.principal, principalFrom);
    const row = store.getSuggestion(id);
    if (row !== null && store.getIdea(row.idea_id, principal.ownerId) === null) {
      throw new ApplicationNotFoundError("idea", row.idea_id);
    }
    const suggestion = suggestions.edit(
      id,
      body.payload as Record<string, unknown>,
      editor,
    );
    persistSuggestion(suggestion);
    return { suggestion };
  });

  // #360: the audit view is a read surface, not a new write path. The idea view
  // supplies the 404 rule; transitions are the event log verbatim (`data` is
  // never summarised, so every recorded reason stays visible) and each source's
  // span hash is derived here — the claim schema stores no such field.
  app.get("/v1/ideas/:id/audit", async (req) => {
    const { id } = req.params as { id: string };
    service.getIdeaView(id);
    const transitions = store.listEvents(principal.ownerId, id).map((event) => ({
      id: event.id,
      at: event.at,
      type: event.type,
      data: event.data,
    }));
    const claims = store.listClaims(id, principal.ownerId).map((claim) => ({
      id: claim.id,
      status: claim.status,
      verifier: claim.verifier ?? null,
      verified_at: claim.verified_at ?? null,
      sources: (claim.sources ?? []).map((source) => ({
        kind: source.kind,
        url: source.url,
        span_sha256:
          typeof source.span === "string" && source.span.length > 0
            ? spanHash(source.span)
            : null,
      })),
    }));
    return { idea_id: id, transitions, claims };
  });

  app.setErrorHandler((error, _req, reply) => {
    if (error instanceof DiversityError) {
      // #444 F2: both brief-compile paths answer the same named refusal. An idea
      // stored before the gate existed is legal old data, but its brief cannot
      // be compiled; the row is not rewritten, so editing the variants (or one
      // compile with LATENT_DIVERSITY_FLOOR=0) is the recovery.
      return reply.code(422).send({
        error: {
          code: error.code,
          message: error.message,
          details: { score: error.score, floor: error.floor },
        },
      });
    }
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
    if (error instanceof ClaimSourceError) {
      return reply.code(400).send({
        error: { code: error.code, message: error.message },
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
    // `#158`: a refused promotion is a rule refusal about the record, not a
    // conflict with the current state, so it answers 422 with its own code. It
    // has to be tested before `TransitionError`, which it extends.
    if (error instanceof PromotionError) {
      return reply.code(422).send({
        error: { code: error.code, message: error.message },
      });
    }
    if (error instanceof TransitionError) {
      return reply.code(409).send({ error: { code: error.code, message: error.message } });
    }
    if (error instanceof GateError) {
      // `#166`: the status names the refusal. A non-human hard-gate decision is
      // 403 (the caller is not allowed), a waiver missing half its evidence is
      // 400 (the caller's payload is incomplete), and everything else the gate
      // engine refuses stays the 409 conflict it was.
      const status =
        error.code === "HUMAN_REQUIRED"
          ? 403
          : error.code === "APPROVAL_REQUIRED"
            ? 400
            : 409;
      return reply.code(status).send({ error: { code: error.code, message: error.message } });
    }
    if (error instanceof CallbackRateLimitedError) {
      // Thrown by `@fastify/rate-limit`'s builder, so it arrives here rather than in
      // the route: the header has to be set on the way out.
      return reply
        .code(429)
        .header("retry-after", String(error.retryAfterSeconds))
        .send({ error: { code: error.code, message: error.message } });
    }
    // #494 R1: a client field that reached the canonical schema and failed it is
    // the caller's mistake. Without this branch the store's refusal surfaced as
    // 500 INTERNAL on a route whose spec documents 400.
    if (error instanceof SchemaValidationError) {
      return reply.code(400).send({
        error: { code: "SCHEMA_INVALID", message: error.message },
      });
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

  // #262: four of the five operations `#134` trimmed. `constraints/undo` has no
  // write path in the tree, so it stays out rather than becoming a stub route.
  app.get("/v1/priors", async () => {
    const outcomes = realisedOutcomes(store, principal.ownerId);
    return {
      priors: questionPriors(
        igem.questions,
        observationsFromOutcomes(
          outcomes,
          constraintStates(store, outcomes, principal.ownerId),
          igem.questions,
        ),
      ),
    };
  });

  app.get("/v1/calibration", async (req, reply) => {
    const { bins } = req.query as { bins?: unknown };
    const options: { bins?: number } = {};
    if (bins !== undefined) {
      const parsed = typeof bins === "string" ? Number(bins) : Number.NaN;
      if (!Number.isInteger(parsed) || parsed < 2 || parsed > 20) {
        return reply.code(400).send({
          error: {
            code: "INVALID_BINS",
            message: `bins must be an integer between 2 and 20, got ${JSON.stringify(bins)}`,
          },
        });
      }
      options.bins = parsed;
    }
    const outcomes = store.listOutcomes(principal.ownerId);
    return calibrationFromOutcomes(
      outcomes,
      constraintStates(store, outcomes, principal.ownerId),
      options,
    );
  });

  app.get("/v1/ideas/:id/outcome", async (req) => {
    const { id } = req.params as { id: string };
    requireIdea(store, id, principal.ownerId);
    return { outcomes: store.readOutcomes(id, principal.ownerId) };
  });

  app.post(
    "/v1/ideas/:id/outcome",
    { schema: { body: { type: "object", required: ["decision"] } } },
    async (req, reply) => {
      const { id } = req.params as { id: string };
      const body = req.body as
        | {
            decision?: unknown;
            decided_at?: unknown;
            realised_success?: unknown;
            supersedes?: unknown;
            notes?: unknown;
          }
        | null;
      requireIdea(store, id, principal.ownerId);
      const decision = body?.decision;
      if (
        decision !== "approved" &&
        decision !== "tested" &&
        decision !== "shipped" &&
        decision !== "abandoned"
      ) {
        return reply.code(400).send({
          error: {
            code: "INVALID_OUTCOME",
            message: `decision must be one of approved, tested, shipped, abandoned, got ${JSON.stringify(decision)}`,
          },
        });
      }
      const decidedAt =
        body?.decided_at === undefined ? new Date().toISOString() : body.decided_at;
      if (typeof decidedAt !== "string" || !isIsoDateTime(decidedAt)) {
        return reply.code(400).send({
          error: {
            code: "INVALID_OUTCOME",
            message: `decided_at must be an ISO 8601 date-time, got ${JSON.stringify(body?.decided_at)}`,
          },
        });
      }
      if (
        body?.realised_success !== undefined &&
        typeof body.realised_success !== "boolean"
      ) {
        return reply.code(400).send({
          error: {
            code: "INVALID_OUTCOME",
            message: "realised_success must be a boolean",
          },
        });
      }
      if (
        body?.notes !== undefined &&
        (typeof body.notes !== "string" || body.notes === "")
      ) {
        return reply.code(400).send({
          error: {
            code: "INVALID_OUTCOME",
            message: "notes must be a non-empty string when present",
          },
        });
      }
      let supersedes: string | undefined;
      if (body?.supersedes !== undefined) {
        if (typeof body.supersedes !== "string") {
          return reply.code(400).send({
            error: { code: "INVALID_OUTCOME", message: "supersedes must be an outcome id" },
          });
        }
        const prior = store.getOutcome(body.supersedes, principal.ownerId);
        if (!prior) {
          return reply.code(400).send({
            error: {
              code: "INVALID_OUTCOME",
              message: `supersedes names an outcome that does not exist: ${body.supersedes}`,
            },
          });
        }
        if (prior.idea_id !== id) {
          return reply.code(400).send({
            error: {
              code: "INVALID_OUTCOME",
              message: `supersedes must name an outcome of idea ${id}, not ${prior.idea_id}`,
            },
          });
        }
        supersedes = body.supersedes;
      }
      const repeatedKey = repeatedIdempotencyKeyMessage(req.raw.headersDistinct);
      if (repeatedKey !== null) {
        return reply.code(400).send({
          error: { code: "INVALID_IDEMPOTENCY_KEY", message: repeatedKey },
        });
      }
      const key = idempotencyKeyFrom(req.headers as Record<string, unknown>);
      const scoped = scopedKey(key, "POST /v1/ideas/:id/outcome");
      if (scoped !== null) {
        const start = await beginIdempotent(
          store,
          scoped,
          // The caller's body, not the server's defaults: `decided_at` is minted
          // per request, so fingerprinting the defaulted value would make every
          // honest retry a conflict.
          fingerprintOf({ idea_id: id, body }),
        );
        if (start.kind === "conflict") return reply.code(409).send(conflictBody(key!));
        if (start.kind === "in-progress") return reply.code(409).send(inProgressBody());
        if (start.kind === "replay") {
          return reply
            .code(start.status)
            .header("idempotency-replayed", "true")
            .send(JSON.parse(start.body) as unknown);
        }
      }
      // The id is server-minted: a client-chosen id could collide with another
      // idea's outcome, and the append-only table has no path to overwrite one.
      const outcome: Outcome = {
        id: `out_${randomUUID().replace(/-/g, "")}`,
        idea_id: id,
        decision,
        decided_at: decidedAt,
        ...(body?.realised_success === undefined
          ? {}
          : { realised_success: body.realised_success }),
        ...(supersedes === undefined ? {} : { supersedes }),
        ...(body?.notes === undefined ? {} : { notes: body.notes as string }),
        schema_version: "1.0.0",
      };
      try {
        const realised = outcome.realised_success;
        store.transaction(() => {
          store.putOutcome(outcome, principal.ownerId);
          // `#719`/`#743`: the outcome route is the production producer of
          // calibration pairs. The outcome and its pair commit in one
          // transaction: a failed append rolls the outcome back, so a 500
          // cannot leave an invisible outcome for the caller's retry to
          // duplicate. The port has no idea or variable field (ADR 0107 §4),
          // so the idea id is the prediction key and its k answers collapse to
          // one pair: the first answered variable in the persisted state order
          // supplies the confidence. A replay returned above; an unlabelled
          // outcome or a state with no answered variable records nothing
          // rather than inventing a label.
          if (typeof realised === "boolean") {
            const state = store.getConstraintState(id, principal.ownerId);
            const first = state
              ? Object.entries(state.variables)[0]
              : undefined;
            if (first !== undefined) {
              new StoreCalibrator(store, principal.ownerId).append(
                { id, confidence: first[1].confidence },
                { id: outcome.id, value: realised },
              );
            }
          }
          // `#745`: completion joins the same commit; a completion throw rolls
          // the outcome and pair back and the catch releases the key.
          if (scoped !== null) store.completeIdempotency(scoped, 201, JSON.stringify(outcome));
        });
        return reply.code(201).send(outcome);
      } catch (error) {
        if (scoped !== null) store.releaseIdempotency(scoped);
        throw error;
      }
    },
  );
  // `#575`: a read-only view of the queue. The server is one owner and the jobs
  // table has no owner column yet, so this is not scoped per caller; the tenancy
  // ADR (#580) owns that boundary. Creation, cancellation and the runner are
  // out of scope, which is why every route here is a `GET`.
  app.get("/v1/jobs", async (req, reply) => {
    const query = req.query as { status?: unknown; limit?: unknown; before?: unknown };
    let status: JobStatus | undefined;
    if (query.status !== undefined) {
      if (
        typeof query.status !== "string" ||
        !(JOB_STATUSES as readonly string[]).includes(query.status)
      ) {
        return reply.code(400).send({
          error: {
            code: "INVALID_STATUS",
            message: `status must be one of: ${JOB_STATUSES.join(", ")}`,
            details: { parameter: "status" },
          },
        });
      }
      status = query.status as JobStatus;
    }
    let limit: number;
    if (query.limit === undefined) {
      limit = LIST_LIMIT_DEFAULT;
    } else {
      if (typeof query.limit !== "string" || !/^\d+$/.test(query.limit)) {
        return reply.code(400).send({
          error: {
            code: "INVALID_LIMIT",
            message: `limit must be an integer from 1 to ${LIST_LIMIT_MAX}`,
            details: { parameter: "limit" },
          },
        });
      }
      limit = Number(query.limit);
      if (!Number.isInteger(limit) || limit < 1 || limit > LIST_LIMIT_MAX) {
        return reply.code(400).send({
          error: {
            code: "INVALID_LIMIT",
            message: `limit must be between 1 and ${LIST_LIMIT_MAX}`,
            details: { parameter: "limit" },
          },
        });
      }
    }
    let before: { updated_at: string; id: string } | undefined;
    try {
      before = jobCursorFrom(query.before);
    } catch (error) {
      if (error instanceof InvalidQuery) {
        return reply.code(400).send({
          error: {
            code: "INVALID_CURSOR",
            message: error.message,
            details: { parameter: "before" },
          },
        });
      }
      throw error;
    }
    const { jobs, has_more } = store.listJobsPage({ status, limit, before });
    return page(jobs, limit, (job) => ({ created_at: job.updated_at, id: job.id }), has_more);
  });

  app.get("/v1/jobs/:id", async (req, reply) => {
    const { id } = req.params as { id: string };
    const job = store.getJob(id);
    if (!job) {
      return reply
        .code(404)
        .send({ error: { code: "JOB_NOT_FOUND", message: `job not found: ${id}` } });
    }
    return job;
  });

  // #183 AC1: the signature covers the raw bytes, so this route needs them
  // verbatim -- a JSON parser that returns an object cannot reproduce them. The
  // parser is added inside a scope so the routes above keep the shared one;
  // `parseAs: "buffer"` is what makes the exact bytes available, and the limit is
  // the same 64 KiB ceiling the signer enforces (`MAX_PAYLOAD_BYTES`, adapters).
  const callbackSecret = options.callbackSecret ?? process.env.LATENT_CALLBACK_SECRET;
  // `#781`: build the closed root-key map once at boot. The route selects exactly
  // one root by `x-latent-kid`; it never tries every secret.
  const currentKeyIds = options.callbackKeyIds ?? ["v1"];
  const previousSecret = options.callbackPreviousSecret ?? process.env.LATENT_CALLBACK_SECRET_PREVIOUS;
  const previousKeyId =
    options.callbackPreviousKeyId ?? process.env.LATENT_CALLBACK_PREVIOUS_KID ?? "v0";
  // `#790`: a blank key id has no header spelling, and a previous root without
  // a current root is a rotation the route can never verify. Refuse both at
  // boot, naming the configured inputs, before building the key map.
  const blankKeyIdIndex = currentKeyIds.findIndex((id) => id.trim() === "");
  if (blankKeyIdIndex !== -1) {
    throw new Error(
      `callbackKeyIds must not contain a blank key id (index ${blankKeyIdIndex})`,
    );
  }
  if (previousKeyId.trim() === "") {
    throw new Error("callbackPreviousKeyId must not be blank");
  }
  if (new Set(currentKeyIds).size !== currentKeyIds.length) {
    throw new Error("duplicate callback key id in callbackKeyIds");
  }
  if (previousSecret && !callbackSecret) {
    throw new Error(
      "callbackPreviousSecret (LATENT_CALLBACK_SECRET_PREVIOUS) requires callbackSecret (LATENT_CALLBACK_SECRET)",
    );
  }
  if (callbackSecret && callbackSecret.length < MIN_ROOT_SECRET_LENGTH) {
    throw new Error(
      `a callback root secret of at least ${MIN_ROOT_SECRET_LENGTH} characters is required`,
    );
  }
  if (previousSecret && previousSecret.length < MIN_ROOT_SECRET_LENGTH) {
    throw new Error(
      `a previous callback root secret of at least ${MIN_ROOT_SECRET_LENGTH} characters is required`,
    );
  }
  const callbackRoots = new Map<string, string>();
  if (callbackSecret) {
    for (const id of currentKeyIds) callbackRoots.set(id, callbackSecret);
  }
  const hasPrevious = Boolean(previousSecret);
  if (hasPrevious && currentKeyIds.includes(previousKeyId)) {
    throw new Error(
      `callback key id ${JSON.stringify(previousKeyId)} cannot be both current and previous`,
    );
  }
  if (hasPrevious && previousSecret) callbackRoots.set(previousKeyId, previousSecret);
  void app.register(rateLimit, { global: false });
  void app.register(async (scope) => {
    // `#183`: the route is reachable without credentials and compares an HMAC per
    // request, so it is rate-limited. `@fastify/rate-limit` is registered at the
    // root with `global: false` and opted in per route: registering it inside this
    // scope looked right and did nothing (a nested `fp` plugin adds its hook to a
    // scope that the route then escapes), which the test below caught as a 401
    // where a 429 belonged. CodeQL's `js/missing-rate-limiting` does not model a
    // hand-written counter -- it kept flagging mine as a high -- and it does model
    // this plugin.
    scope.addContentTypeParser("application/json", { parseAs: "buffer" }, (_req, body, done) => {
      done(null, body);
    });
    scope.post(
      "/v1/jobs/callback",
      {
        bodyLimit: 65_536,
        config: {
          rateLimit: {
            max: options.callbackRateLimit?.max ?? 30,
            timeWindow: options.callbackRateLimit?.windowMs ?? 60_000,
            keyGenerator: (request: { ip: string }) => request.ip,
            errorResponseBuilder: (
              _request: unknown,
              context: { max: number; after: string },
            ) =>
              new CallbackRateLimitedError(
                `${context.max} callbacks per ${context.after} from one client`,
                Number.parseInt(context.after, 10) || 1,
              ),
          },
        },
      },
      async (req, reply) => {
      if (!callbackSecret) {
        return reply.code(503).send({
          error: {
            code: "CALLBACK_SECRET_MISSING",
            message:
              "this server has no LATENT_CALLBACK_SECRET, so it cannot verify a callback and will not act on one",
          },
        });
      }
      const header = (name: string): string | null => {
        const value = req.headers[name];
        return typeof value === "string" && value !== "" ? value : null;
      };
      const signature = header("x-latent-signature");
      const kid = header("x-latent-kid");
      const nonce = header("x-latent-nonce");
      const timestamp = header("x-latent-timestamp");
      if (!signature || !kid || !nonce || !timestamp) {
        return reply.code(400).send({
          error: {
            code: "CALLBACK_HEADERS_MISSING",
            message:
              "a callback needs x-latent-signature, x-latent-kid, x-latent-nonce and x-latent-timestamp",
          },
        });
      }
      const rootSecret = callbackRoots.get(kid);
      if (!rootSecret) {
        return reply.code(401).send({
          error: {
            code: "CALLBACK_KID_UNKNOWN",
            message: `key id ${JSON.stringify(kid)} is not configured; this server accepts ${[...callbackRoots.keys()].join(", ")}`,
          },
        });
      }
      if (!Buffer.isBuffer(req.body)) {
        return reply.code(415).send({
          error: {
            code: "CALLBACK_BODY_NOT_RAW",
            message: "the callback route needs a raw application/json body",
          },
        });
      }
      const body = req.body.toString("utf8");
      let parsed: unknown;
      try {
        parsed = JSON.parse(body);
      } catch {
        return reply.code(400).send({
          error: { code: "CALLBACK_BODY_INVALID", message: "the callback body is not JSON" },
        });
      }
      const record =
        typeof parsed === "object" && parsed !== null ? (parsed as Record<string, unknown>) : {};
      const jobId = typeof record.job_id === "string" ? record.job_id : "";
      if (jobId === "") {
        return reply.code(400).send({
          error: { code: "CALLBACK_JOB_ID_MISSING", message: "the callback body needs a job_id" },
        });
      }
      // The verifier requires a Set; a fresh one leaves the decision to the table
      // below. A process-local Set would accept the second delivery after a
      // restart, and two instances would each accept the same nonce.
      const accepted = verifyJobCallback({
        secret: rootSecret,
        jobId,
        timestamp,
        nonce,
        body,
        keyId: kid,
        signature,
        seenNonces: new Set<string>(),
      });
      if (!accepted) {
        return reply.code(401).send({
          error: {
            code: "CALLBACK_SIGNATURE_INVALID",
            message: "the callback signature does not verify for this job",
          },
        });
      }
      if (record.status !== undefined && record.status !== "done") {
        return reply.code(400).send({
          error: {
            code: "CALLBACK_STATUS_UNSUPPORTED",
            message: `a callback may only report "done", got ${JSON.stringify(record.status)}`,
          },
        });
      }
      try {
        // One transaction: the nonce is spent only if the transition commits, so
        // a retry of a delivery that hit a 409 still finds its nonce available.
        const completed = store.completeJobOnce(jobId, nonce, { kid });
        return reply.code(200).send({ job_id: jobId, status: completed.status });
      } catch (error) {
        if (error instanceof JobError && error.code === "CALLBACK_REPLAYED") {
          // The nonce was already spent by a delivery that committed. 409 rather
          // than 200: a runtime that retries learns it was a duplicate instead of
          // believing it succeeded twice.
          return reply.code(409).send({
            error: { code: "CALLBACK_REPLAYED", message: error.message },
          });
        }
        if (error instanceof JobError && error.code === "JOB_NOT_RUNNING") {
          return reply.code(409).send({
            error: { code: "CALLBACK_JOB_NOT_RUNNING", message: error.message },
          });
        }
        if (error instanceof JobError && error.code === "JOB_NOT_FOUND") {
          return reply.code(404).send({
            error: { code: "CALLBACK_JOB_NOT_FOUND", message: error.message },
          });
        }
        throw error;
      }
    });
  });

  return withNotFoundHandler(app);
}

/**
 * The shape `decided_at` promises, not merely "something `Date.parse` accepts"
 * (#494 R1): `"2026-12-06 17:00"` parses, reached `putOutcome()`, failed the
 * canonical schema and came back as 500. The regex pins the ISO 8601 form; the
 * calendar round trip rejects `2026-02-30` and `:60`, which `Date.parse` rolls
 * over silently, while an offset such as `+02:00` stays legal.
 */
const ISO_DATE_TIME = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.\d{1,9})?(?:Z|[+-]\d{2}:\d{2})$/;

function isIsoDateTime(value: string): boolean {
  const m = ISO_DATE_TIME.exec(value);
  if (m === null || Number.isNaN(Date.parse(value))) return false;
  const year = Number(m[1]);
  const month = Number(m[2]);
  const day = Number(m[3]);
  const hour = Number(m[4]);
  const minute = Number(m[5]);
  const second = Number(m[6]);
  const when = new Date(Date.UTC(year, month - 1, day, hour, minute, second));
  return (
    when.getUTCFullYear() === year &&
    when.getUTCMonth() === month - 1 &&
    when.getUTCDate() === day &&
    when.getUTCHours() === hour &&
    when.getUTCMinutes() === minute &&
    when.getUTCSeconds() === second
  );
}

/** The outcomes that happened; `nextQuestion` applies the same filter to evidence. */
function realisedOutcomes(
  store: Store,
  ownerId: string,
): Array<Outcome & { realised_success: boolean }> {
  return store
    .listOutcomes(ownerId)
    .filter(
      (outcome): outcome is Outcome & { realised_success: boolean } =>
        typeof outcome.realised_success === "boolean",
    );
}

/** The answered constraint state of every idea an outcome names, read once each. */
function constraintStates(
  store: Store,
  outcomes: readonly Outcome[],
  ownerId: string,
): Map<string, ConstraintState> {
  const states = new Map<string, ConstraintState>();
  for (const outcome of outcomes) {
    if (states.has(outcome.idea_id)) continue;
    const state = store.getConstraintState(outcome.idea_id, ownerId);
    if (state) states.set(outcome.idea_id, state);
  }
  return states;
}

/** The 404 the other idea routes raise, so one handler maps it. */
function requireIdea(store: Store, id: string, ownerId: string): void {
  if (!store.getIdea(id, ownerId)) throw new ApplicationNotFoundError("idea", id);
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
  runner?: { stop(): Promise<void> },
): void {
  let closing = false;
  const shutdown = (signal: string): void => {
    if (closing) return;
    closing = true;
    console.error(`latent shutting down on ${signal}`);
    // The runner stops between jobs, so SIGTERM never leaves a claim the store
    // still believes is live (`#577`). `stop()` resolves after the in-flight
    // tick, which is what keeps `app.close()` from racing a submission.
    void (runner?.stop() ?? Promise.resolve())
      .then(() => app.close())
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

/**
 * `#577`: the job runner, opt-in through the environment.
 *
 * Off unless `LATENT_JOB_RUNNER=1`. Starting a consumer by default would change
 * what an existing deployment does to its queue on upgrade -- a job that was
 * queued and ignored would suddenly run and spend -- so the switch is explicit.
 * The runtime comes from the same `runtimeFromEnv` the rest of the server uses,
 * which means a missing URL pair fails closed at startup instead of producing a
 * loop that claims jobs and has nowhere to send them.
 */
export function jobRunnerFromEnv(
  store: Store,
  env: NodeJS.ProcessEnv = process.env,
): JobRunner | null {
  if ((env.LATENT_JOB_RUNNER ?? "").trim() !== "1") return null;
  const rawCap = (env.LATENT_MAX_OPEN_JOBS ?? "").trim();
  return new JobRunner({
    store,
    runtime: runtimeFromEnv(env),
    ...(rawCap === "" ? {} : { maxOpenJobs: Number(rawCap) }),
    onEvent: (event) => {
      console.error(JSON.stringify({ at: new Date().toISOString(), runner: event }));
    },
  });
}

/**
 * A bind that is not loopback is a public exposure. The product has no account
 * system yet (one writer, one store), so a public bind without a bearer token or
 * a Host allowlist would be an open endpoint. Refuse to start rather than trust
 * an operator to remember two environment variables (#164, #454).
 */
export function publicExposureProblem(
  host: string,
  authToken: string,
  allowedHosts: string,
): string | null {
  const normalized = host.trim().toLowerCase();
  if (normalized === "127.0.0.1" || normalized === "::1" || normalized === "localhost") {
    return null;
  }
  if (authToken.trim().length < 16) {
    return "a non-loopback bind requires LATENT_AUTH_TOKEN (at least 16 characters)";
  }
  if (
    allowedHosts
      .split(",")
      .map((entry) => entry.trim())
      .filter((entry) => entry.length > 0).length === 0
  ) {
    return "a non-loopback bind requires LATENT_ALLOWED_HOSTS (comma-separated public hosts)";
  }
  return null;
}

const isMain =
  process.argv[1] !== undefined &&
  import.meta.url === pathToFileURL(process.argv[1]).href;

if (isMain && (process.env.LATENT_GITHUB_CLIENT_ID || process.env.LATENT_GITHUB_CLIENT_SECRET || process.env.LATENT_ORIGIN)) {
  void import("./workspaces.js").then(({ startWorkspaces }) => startWorkspaces());
} else if (isMain) {
  // A local tool binds loopback by default. A container or a reverse-proxied
  // deployment sets `LATENT_HOST=0.0.0.0`; the Host allowlist and the bearer
  // token are what keep that from becoming an open endpoint.
  const host = process.env.LATENT_HOST ?? "127.0.0.1";
  const port = Number(process.env.LATENT_PORT ?? 4310);
  // A non-loopback bind is also a Host boundary: name the public hosts so a
  // DNS-rebinding request cannot borrow this process through a foreign Host.
  // Run this against what the operator configured *before* resolving a token:
  // `resolveAuthFromEnv` creates `data/runtime/auth-token` when none is set,
  // and a token this process generated for itself must not satisfy the guard
  // (#510). `LATENT_AUTH=off` is not a configured token either, so a public
  // bind still refuses it.
  const exposure = publicExposureProblem(
    host,
    configuredAuthToken(process.env) ?? "",
    process.env.LATENT_ALLOWED_HOSTS ?? "",
  );
  if (exposure !== null) {
    console.error(`latent refuses to start: ${exposure}`);
    process.exit(1);
  }
  const dbPath = process.env.LATENT_DB_PATH ?? "data/runtime/latent.sqlite";
  if (dbPath !== ":memory:") {
    mkdirSync(dirname(resolve(dbPath)), { recursive: true });
  }
  const store = new Store(dbPath);
  // #164 AC3/AC7: resolve the token (or the explicit opt-out) before a server
  // exists. A weak token or a missing configuration stops here, before listen.
  // #539: the containment policy point. Without an explicit root the guard is
  // vacuous, because the default branch resolves relative to `cwd`.
  const resolved = resolveAuthFromEnv(undefined, { root: REPO_ROOT });
  const auth: AuthOption =
    resolved.mode === "off"
      ? "off"
      : { token: resolved.token, source: resolved.source };
  // `#577`: resolved before listen, started after it, so the callback route the
  // runtime answers is already accepting deliveries when the first job goes out.
  const runner = jobRunnerFromEnv(store);
  // `#665`: the console reports this through `/v1/runtime`. The mode is the
  // same value `reconstructorFromEnv` reads, so the badge cannot disagree with
  // the engine that actually produced the reading.
  const reconstructorMode = (process.env.LATENT_RECONSTRUCTOR ?? "template").trim();
  const modelReplay =
    reconstructorMode === "model" && process.env.LATENT_MODEL_REPLAY === "1";
  const app = buildServer({
    store,
    logger: true,
    auth,
    host,
    port,
    modelProvider:
      reconstructorMode === "model"
        ? "model"
        : reconstructorMode === "template"
          ? "template"
          : "custom",
    modelName: process.env.LATENT_MODEL_NAME ?? null,
    modelReplay,
    reconstructor: reconstructorFromEnv(process.env, {
      meter: store,
      // The adapter sink predates owner scoping and names no owner; the
      // deployment principal owns the audit rows it writes.
      events: {
        appendEvent: (type, subject, data, at) =>
          store.appendEvent(type, subject, resolvePrincipal(process.env).ownerId, data, at),
      },
      budget: store,
    }),
  });
  app
    .listen({ port, host })
    .then(() => {
      console.error(`latent listening on http://${host}:${port}`);
      if (runner) {
        console.error("latent job runner started (LATENT_JOB_RUNNER=1)");
        runner.start();
      }
    })
    .catch((error: unknown) => {
      console.error(error instanceof Error ? error.message : String(error));
      process.exit(1);
    });

  installShutdownHandlers(app, store, runner ?? undefined);
}

/**
 * `#581`: a body may restate the bearer identity, never replace it. The status
 * and code are read by the generic 4xx branch in the error handler, so the
 * refusal keeps `PRINCIPAL_MISMATCH` and does not collapse into `500 INTERNAL`.
 * Declared after `buildServer` so adding it does not move the file's doc anchors.
 */
class PrincipalMismatchError extends Error {
  readonly statusCode = 403;
  readonly code = "PRINCIPAL_MISMATCH";

  constructor(
    stated: PrincipalRef,
    authenticated: PrincipalRef,
  ) {
    super(
      `body principal ${stated.kind}:${stated.id} does not match the authenticated ` +
        `${authenticated.kind}:${authenticated.id}`,
    );
    this.name = "PrincipalMismatchError";
  }
}

/**
 * The write-side identity rule. `installAuth` attaches the token's principal to
 * the request; a body may restate the same principal, but a well-formed body
 * that names a different one is a 403, not a silent override. In `auth: "off"`
 * mode there is no token, so `parse` (the caller's `principalFrom`) stays the
 * only source and the local opt-out keeps working.
 */
function principalFor(
  req: unknown,
  stated: unknown,
  parse: (value: unknown) => PrincipalRef,
): PrincipalRef {
  const authenticated = (req as { principal?: Principal }).principal;
  if (authenticated === undefined) return parse(stated);
  const declared = stated === undefined || stated === null ? null : parse(stated);
  if (
    declared !== null &&
    (declared.id !== authenticated.id || declared.kind !== authenticated.kind)
  ) {
    throw new PrincipalMismatchError(declared, authenticated);
  }
  return { id: authenticated.id, kind: authenticated.kind };
}

export function registerConsole(app: FastifyInstance): void {
  app.get("/", async (_req, reply) => serveStatic(reply, "index.html"));
  app.get("/index.html", async (_req, reply) => serveStatic(reply, "index.html"));
  app.get("/ui", async (_req, reply) => serveStatic(reply, "index.html"));
  app.get("/ui/", async (_req, reply) => serveStatic(reply, "index.html"));
  app.get("/ui/index.html", async (_req, reply) => serveStatic(reply, "index.html"));
  app.get("/assets/app.js", async (_req, reply) => serveStatic(reply, "assets/app.js"));
  app.get("/assets/boot.js", async (_req, reply) =>
    serveStatic(reply, "assets/boot.js"),
  );
  app.get("/assets/lib/render.js", async (_req, reply) =>
    serveStatic(reply, "assets/lib/render.js"),
  );
  app.get("/assets/lib/i18n.js", async (_req, reply) =>
    serveStatic(reply, "assets/lib/i18n.js"),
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
}

/**
 * `#771`: an unknown path or an undeclared method never reaches a route, so the
 * handler cannot produce the envelope there. Registering the fallback after every
 * route leaves the auth hook's unmatched-path rule intact and answers in the same
 * shape as every other refusal.
 */
function withNotFoundHandler(app: FastifyInstance): FastifyInstance {
  app.setNotFoundHandler((req, reply) => {
    reply.code(404).send({
      error: {
        code: "ROUTE_NOT_FOUND",
        message: `no route for ${req.method} ${req.url}`,
      },
    });
  });
  return app;
}

/**
 * `#771`: a malformed URL is refused by the router before any route or error
 * handler exists. `frameworkErrors` is the hook that reaches it. Classified
 * framework errors get the envelope; the rest fall through to Fastify's own error
 * serialization, so an unrequested path like an over-long parameter keeps its
 * existing status and code here.
 */
function frameworkErrorHandler(
  error: FastifyError,
  _request: FastifyRequest,
  reply: FastifyReply,
): void {
  const classified = classifyError(error);
  if (classified === null) {
    reply.send(error);
    return;
  }
  reply.code(classified.status).send({
    error: {
      code: classified.code,
      message: classified.message,
      ...(classified.details === undefined ? {} : { details: classified.details }),
    },
  });
}
