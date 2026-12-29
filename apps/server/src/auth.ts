import { randomBytes } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, resolve, sep } from "node:path";
import { assertStrongToken, scopeAllows } from "@latent/core";
import type { Principal, PrincipalKind } from "@latent/core";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import type { Store } from "@latent/store";

/**
 * The local API's identity boundary (`#164`): a bearer token resolves to one
 * `Principal`, the scope grammar decides which `/v1` route it may call, and a
 * failed attempt is counted per caller so guessing is expensive.
 *
 * The token is never compared as plaintext. `Store.findToken` looks the
 * presented value up by its non-secret prefix and compares salted SHA-256
 * verifiers with `timingSafeEqual`; this module never sees the stored hash.
 */

export const AUTH_REALM = "latent";
export const DEFAULT_TOKEN_PATH = "data/runtime/auth-token";
export const FAILED_AUTH_LIMIT = 120;
export const FAILED_AUTH_WINDOW_MS = 60_000;

/** The bootstrap principal is the single local caller; it owns no domain row. */
export const BOOTSTRAP_PRINCIPAL_ID = "prn_local";
export const BOOTSTRAP_OWNER_ID = "local";

export type AuthErrorCode =
  | "AUTH_NOT_CONFIGURED"
  | "AUTH_REQUIRED"
  | "SCOPE_DENIED"
  | "RATE_LIMITED"
  | "AUTH_TOKEN_FILE_OUTSIDE_ROOT"
  | "AUTH_ROOT_REQUIRED";

export class AuthError extends Error {
  constructor(
    readonly code: AuthErrorCode,
    message: string,
  ) {
    super(message);
    this.name = "AuthError";
  }
}

/**
 * `ServerOptions.auth`:
 *   - omitted       — startup refuses with `AUTH_NOT_CONFIGURED` (AC7);
 *   - `"off"`       — the explicit local opt-out; `auth.disabled` is audited;
 *   - an object     — the resolved bootstrap token and the principal it names.
 */
export type AuthOption =
  | "off"
  | {
      token: string;
      ownerId?: string;
      kind?: PrincipalKind;
      /** Injected clock for the failure window and the principal's `created_at`. */
      now?: () => number;
      /** Where the token came from, for an operator reading the audit trail. */
      source?: AuthSource;
    };

/**
 * How this process obtained the bearer token.
 *
 * `"default-file"` is a token already at the default path that this process
 * only read; `"generated"` is reserved for a file this process's own `wx`
 * write created (`#648`). `"env"` and `"file"` name the configured sources.
 */
export type AuthSource = "env" | "file" | "generated" | "default-file";

export type ResolvedAuth =
  | { mode: "off" }
  | {
      mode: "token";
      token: string;
      source: AuthSource;
      path?: string;
    };

/**
 * Resolve the bootstrap token before a server is built (AC3).
 *
 * Order: `LATENT_AUTH_TOKEN`, `LATENT_AUTH_TOKEN_FILE`, then
 * `<cwd>/data/runtime/auth-token`. A missing default file is created with 32
 * random bytes and mode `0600`; the caller reads it back so the value this
 * process uses is the bytes on disk. `LATENT_AUTH=off` is checked first and is
 * the only way to run without a token.
 *
 * Every token, from any source, passes `assertStrongToken`; a weak one is
 * refused before `listen` with `AUTH_TOKEN_WEAK`.
 */
export function resolveAuthFromEnv(
  env: NodeJS.ProcessEnv = process.env,
  options: { cwd?: string; root?: string; generate?: boolean } = {},
): ResolvedAuth {
  if ((env.LATENT_AUTH ?? "").trim().toLowerCase() === "off") return { mode: "off" };

  // Trim the direct value the same way `readTokenFile` trims a file: a secret
  // manager that appends a newline must produce the token an HTTP client can
  // send, not a longer string the `bearerToken` regex would refuse.
  const direct = env.LATENT_AUTH_TOKEN?.trim();
  if (direct !== undefined && direct !== "") {
    assertToken(direct);
    return { mode: "token", token: direct, source: "env" };
  }

  const cwd = options.cwd ?? process.cwd();
  const configured = env.LATENT_AUTH_TOKEN_FILE;
  if (configured !== undefined && configured !== "") {
    const path = resolve(cwd, configured);
    const token = readTokenFile(path);
    assertToken(token);
    return { mode: "token", token, source: "file", path };
  }

  const path = resolve(cwd, DEFAULT_TOKEN_PATH);
  // `#567`: `#539` compares the generated path against `root`, but `root`
  // used to default to `cwd` -- a boundary that always contains the path it
  // guards. An embedder that forgot `root` therefore held protection that
  // could not fire. A write needs a stated boundary, so generation without one
  // refuses before the default path is even read.
  //
  // Reading the default path without a root is refused on purpose (`#629`):
  // that path is exactly where this function writes, so a token there is
  // trusted only when the caller stated the boundary it must stay inside. The
  // configured `LATENT_AUTH_TOKEN_FILE` read returns above and stays root-free
  // -- a mounted secret is a deployment the caller already placed -- and
  // `generate: false` skips this guard, because a call that cannot write needs
  // no boundary.
  if (
    options.generate !== false &&
    (options.root === undefined || options.root.trim() === "")
  ) {
    throw new AuthError(
      "AUTH_ROOT_REQUIRED",
      `refusing to generate ${DEFAULT_TOKEN_PATH} without a \`root\`; pass the directory the token must stay inside`,
    );
  }
  // `#539`: `resolve()` normalises a path, it does not contain one. The
  // generated token is the one branch that *writes*, so it is the one branch
  // that checks where it landed: a `cwd` an operator did not choose must not
  // turn into a credential file and its directories somewhere else.
  //
  // The check sits inside the "nothing there yet" branch on purpose. A token
  // that already exists is read, not created: refusing it would turn a working
  // deployment -- one started from a `cwd` outside the root it was given --
  // into an outage at exactly the moment the guard is supposed to protect it.
  // The configured read above is unguarded for the same reason: a token mounted
  // at `/run/secrets/...` is a working deployment.
  let source: AuthSource = "default-file";
  if (readTokenFileIfPresent(path) === null) {
    if (options.generate === false) {
      throw new AuthError(
        "AUTH_NOT_CONFIGURED",
        `no LATENT_AUTH_TOKEN, LATENT_AUTH_TOKEN_FILE or ${DEFAULT_TOKEN_PATH}, and generation is off`,
      );
    }
    // `root` arrives from configuration; `resolve()` gives it the same canonical
    // form as `path`, so a trailing separator cannot refuse a path inside it.
    // `#567` proves `options.root` is defined on this path (generation is
    // enabled and the guard above refused a missing root), so `?? cwd` is a
    // type-level fallback only -- never the boundary the guard checks against.
    const root = resolve(options.root ?? cwd);
    if (path !== root && !path.startsWith(root + sep)) {
      throw new AuthError(
        "AUTH_TOKEN_FILE_OUTSIDE_ROOT",
        `refusing to create ${DEFAULT_TOKEN_PATH} outside ${root}: ${path}`,
      );
    }
    mkdirSync(dirname(path), { recursive: true });
    const generated = randomBytes(32).toString("base64url");
    try {
      // `wx` makes a concurrent first start lose the race and the existing file
      // win; the read below is what this process actually authenticates with.
      writeFileSync(path, generated, { mode: 0o600, flag: "wx" });
      source = "generated";
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
    }
  }
  const token = readTokenFile(path);
  assertToken(token);
  return { mode: "token", token, source, path };
}

/**
 * The token the operator configured, or `null` when there is none.
 *
 * This is `resolveAuthFromEnv` with generation off, read as a value: a public
 * bind has to decide "configured" before `resolveAuthFromEnv` would create
 * `data/runtime/auth-token`. A token generated here-and-now is not an operator
 * decision, so it must not satisfy the exposure guard (#510).
 */
export function configuredAuthToken(
  env: NodeJS.ProcessEnv = process.env,
  options: { cwd?: string } = {},
): string | null {
  try {
    const resolved = resolveAuthFromEnv(env, { ...options, generate: false });
    return resolved.mode === "token" ? resolved.token : null;
  } catch (error) {
    if (error instanceof AuthError && error.code === "AUTH_NOT_CONFIGURED") return null;
    throw error;
  }
}

/**
 * Read a token file, or `null` when it does not exist. The check is the read:
 * `existsSync` followed by `readFileSync` is a check-then-use race, and a file
 * created or removed between the two would decide the wrong token.
 */
function readTokenFileIfPresent(path: string): string | null {
  try {
    return readFileSync(path, "utf8").trim();
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw error;
  }
}

function readTokenFile(path: string): string {
  const token = readTokenFileIfPresent(path);
  if (token === null) {
    throw new AuthError("AUTH_NOT_CONFIGURED", `token file ${path} does not exist`);
  }
  return token;
}

function assertToken(token: string): void {
  assertStrongToken(token);
}

/**
 * Create or find the bootstrap principal and its token verifier. A token this
 * store already knows resolves to its principal; a changed token revokes the
 * old bootstrap secret in the same transaction, which is what makes rotation
 * at startup a rotation rather than a second valid credential.
 */
export function ensureBootstrapPrincipal(
  store: Store,
  config: Exclude<AuthOption, "off">,
): Principal {
  const found = store.findToken(config.token);
  if (found !== null) return found.principal;
  const createdAt = new Date((config.now ?? Date.now)()).toISOString();
  const principal: Principal = {
    id: BOOTSTRAP_PRINCIPAL_ID,
    kind: config.kind ?? "service",
    ownerId: config.ownerId ?? BOOTSTRAP_OWNER_ID,
    scopes: ["*"],
    createdAt,
  };
  store.putPrincipal(principal);
  store.rotateToken({ principalId: principal.id, token: config.token, at: createdAt });
  return principal;
}

/**
 * The scope a matched `/v1` route requires.
 *
 * `undefined` means "not a `/v1` route" (a public route or the 404 handler).
 * `null` means a `/v1` route with no entry in the table: the guard denies it,
 * so a route added without a scope fails closed instead of shipping anonymous.
 */
export function requiredScope(method: string, route: string): string | null | undefined {
  if (!route.startsWith("/v1/")) return undefined;
  // Fastify auto-registers a HEAD beside every GET. It carries the same handler
  // and the same result, so it must carry the same scope; keying only the exact
  // method made `HEAD /v1/fragments` a 403 for a valid `fragments:read` token.
  const upper = method.toUpperCase();
  const readMethod = upper === "HEAD" ? "GET" : upper;
  return ROUTE_SCOPES[`${readMethod} ${route}`] ?? null;
}

/**
 * `/v1` routes that carry their own credential instead of a bearer token.
 *
 * `#183`: the job callback is signed with an HMAC over the raw body, and the
 * signature, key id, timestamp and durable nonce are the credential. It is not
 * given a scope because the runtime that calls back holds the callback secret,
 * not the owner's API token; making it take a bearer token as well would put
 * the owner credential in a second place for no added check.
 */
export const SIGNATURE_AUTHENTICATED_ROUTES: ReadonlySet<string> = new Set([
  "POST /v1/jobs/callback",
]);

/** One entry per registered `/v1` route; a read and a write are distinct. */
export const ROUTE_SCOPES: Readonly<Record<string, string>> = {
  "GET /v1/fragments": "fragments:read",
  "POST /v1/fragments": "fragments:write",
  "GET /v1/fragments/:id": "fragments:read",
  "GET /v1/ideas": "ideas:read",
  "POST /v1/ideas": "ideas:write",
  "GET /v1/ideas/:id": "ideas:read",
  "GET /v1/ideas/:id/constraints": "ideas:read",
  "POST /v1/ideas/:id/claims/:claimId/sources": "claims:write",
  "POST /v1/ideas/:id/claims/:claimId/verify": "claims:write",
  "POST /v1/ideas/:id/constraints/answer": "ideas:write",
  "POST /v1/ideas/:id/assumptions/:assumptionId/decide": "ideas:write",
  "POST /v1/ideas/:id/gates/:gateId/decide": "gates:write",
  "POST /v1/ideas/:id/promote": "ideas:write",
  "POST /v1/ideas/:id/brief": "briefs:write",
  "GET /v1/ideas/:id/brief": "briefs:read",
  "GET /v1/ideas/:id/audit": "audit:read",
  "GET /v1/ideas/:id/suggestions": "ideas:read",
  "POST /v1/ideas/:id/suggestions": "ideas:write",
  "POST /v1/suggestions/:id/decide": "ideas:write",
  "POST /v1/suggestions/:id/edit": "ideas:write",
  "POST /v1/ideas/:id/park": "ideas:write",
  "POST /v1/ideas/:id/kill": "ideas:write",
  "POST /v1/ideas/:id/revive": "ideas:write",
  "GET /v1/priors": "priors:read",
  "GET /v1/calibration": "calibration:read",
  "GET /v1/ideas/:id/outcome": "outcomes:read",
  "POST /v1/ideas/:id/outcome": "outcomes:write",
  "POST /v1/retrieval/search": "retrieval:read",
  "GET /v1/jobs": "jobs:read",
  "GET /v1/jobs/:id": "jobs:read",
  "GET /v1/verticals": "ideas:read",
  "GET /v1/runtime": "ideas:read",
  "POST /v1/verticals/igem/components": "ideas:read",
  "GET /v1/ideas/:id/plan": "ideas:read",
};

/** Install the `onRequest` gate and return the bootstrap principal. */
export function installAuth(
  app: FastifyInstance,
  store: Store,
  config: Exclude<AuthOption, "off">,
): Principal {
  const principal = ensureBootstrapPrincipal(store, config);
  const now = config.now ?? Date.now;
  // A fixed window per caller. The map is swept past a page of addresses so a
  // scanner rotating through them cannot make it the leak; the count is
  // in-memory and resets on restart, which ADR 0076 records rather than hides.
  const windows = new Map<string, { started: number; count: number }>();

  const retryAfter = (address: string): number | null => {
    const at = now();
    const window = windows.get(address);
    if (window === undefined || at - window.started >= FAILED_AUTH_WINDOW_MS) return null;
    if (window.count < FAILED_AUTH_LIMIT) return null;
    return Math.max(1, Math.ceil((window.started + FAILED_AUTH_WINDOW_MS - at) / 1000));
  };

  const recordFailure = (address: string): void => {
    const at = now();
    const window = windows.get(address);
    if (window === undefined || at - window.started >= FAILED_AUTH_WINDOW_MS) {
      windows.set(address, { started: at, count: 1 });
    } else {
      window.count += 1;
    }
    if (windows.size > 1024) {
      for (const [key, value] of windows) {
        if (at - value.started >= FAILED_AUTH_WINDOW_MS) windows.delete(key);
      }
    }
  };

  app.addHook("onRequest", async (req: FastifyRequest, reply: FastifyReply) => {
    const route = req.routeOptions?.url;
    // An unmatched path has no route pattern and must stay a 404, not turn into
    // a 401/403. Public routes (`/healthz`, `/readyz`, `/`, the UI) are not
    // `/v1` and are skipped by the same test.
    if (route === undefined || !route.startsWith("/v1/")) return;
    if (SIGNATURE_AUTHENTICATED_ROUTES.has(`${req.method.toUpperCase()} ${route}`)) return;
    const required = requiredScope(req.method, route);

    const retry = retryAfter(req.ip);
    if (retry !== null) {
      return reply
        .code(429)
        .header("retry-after", String(retry))
        .send({
          error: {
            code: "RATE_LIMITED",
            message: `too many failed authentications; retry in ${String(retry)}s`,
          },
        });
    }

    const token = bearerToken(req.headers.authorization);
    const match = token === null ? null : store.findToken(token);
    if (match === null) {
      recordFailure(req.ip);
      return reply
        .header("www-authenticate", `Bearer realm="${AUTH_REALM}"`)
        .code(401)
        .send({
          error: {
            code: "AUTH_REQUIRED",
            message: "a valid bearer token is required",
          },
        });
    }

    store.markTokenUsed(match.token.id, new Date(now()).toISOString());
    (req as FastifyRequest & { principal?: Principal }).principal = match.principal;

    if (required === null || required === undefined) {
      return reply.code(403).send({
        error: {
          code: "SCOPE_DENIED",
          message: "this route has no declared scope and is closed by default",
        },
      });
    }
    if (!(match.principal.scopes ?? []).some((scope) => scopeAllows(scope, required))) {
      return reply.code(403).send({
        error: {
          code: "SCOPE_DENIED",
          message: `the principal does not hold ${required}`,
        },
      });
    }
  });
  return principal;
}

/**
 * `Bearer <token>` with the scheme case-insensitive, as RFC 7235 requires.
 * Node joins repeated headers with `", "`, and a joined pair is refused rather
 * than guessed at: two credentials in one header is a caller error.
 */
function bearerToken(raw: string | string[] | undefined): string | null {
  const value = Array.isArray(raw) ? raw[0] : raw;
  if (typeof value !== "string") return null;
  const match = /^Bearer\s+([^\s,]+)$/i.exec(value.trim());
  return match?.[1] ?? null;
}
