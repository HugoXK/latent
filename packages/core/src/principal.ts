/**
 * Identity before permission (`#164`): one bearer token resolves to one
 * `Principal`, and the scope grammar below says exactly which resource action
 * that Principal may take. This module is pure — no store, no clock, no I/O —
 * so the grammar is testable without a database and cannot quietly consult the
 * process environment.
 *
 * A scope is one of three shapes, and nothing else:
 *
 *   - `*`                  — every known action on every known resource;
 *   - `resource:*`         — every action on one resource;
 *   - `resource:action`    — one action on one resource.
 *
 * Segment matching is exact. `fragments:read` does not grant
 * `fragments:read:any`, `fragments` does not grant `fragments:read`, and
 * `fragments*` is not a wildcard — it is a malformed scope and `parseScope`
 * refuses it. Implicit prefix matching is the failure mode this grammar exists
 * to prevent: `files:read` must never grant `files:readsecret`.
 */

/** The kinds of caller a token may identify. */
export type PrincipalKind = "human" | "agent" | "service";

const PRINCIPAL_KINDS: readonly PrincipalKind[] = ["human", "agent", "service"];

/** Resources the `/v1` routes name. A new resource is added here, deliberately. */
export const PRINCIPAL_RESOURCES = [
  "fragments",
  "ideas",
  "claims",
  "gates",
  "briefs",
  "audit",
  "priors",
  "calibration",
  "outcomes",
  "retrieval",
  "memory",
  "jobs",
] as const;

/** Actions a scope may name. A read and a write are not interchangeable. */
export const PRINCIPAL_ACTIONS = ["read", "write"] as const;

/**
 * Resources that have no write route today. `jobs` is the read-only queue view
 * (`#575`); `memory` exposes only `GET /v1/memory/search` (`#799`) and its write
 * operations stay in the CLI. A `memory:write` grant would authorize nothing
 * while looking like a capability, so the grammar refuses it until a write route
 * exists.
 */
const READ_ONLY_RESOURCES: ReadonlySet<string> = new Set(["jobs", "memory"]);

export type PrincipalResource = (typeof PRINCIPAL_RESOURCES)[number];
export type PrincipalAction = (typeof PRINCIPAL_ACTIONS)[number];

/** A parsed, canonical scope. */
export type Scope = "*" | `${PrincipalResource}:*` | `${PrincipalResource}:${PrincipalAction}`;

/** A principal as the store persists it and the server authenticates it. */
export interface Principal {
  readonly id: string;
  readonly kind: PrincipalKind;
  readonly ownerId: string;
  /**
   * The scopes a bearer token grants. Absent on a deployment principal resolved
   * from the environment (`resolvePrincipal`), which is not a token row.
   */
  readonly scopes?: readonly Scope[];
  /** When the token principal's row was created; absent on a deployment principal. */
  readonly createdAt?: string;
}

export type PrincipalErrorCode =
  | "PRINCIPAL_SCOPE_INVALID"
  | "PRINCIPAL_INVALID"
  | "AUTH_TOKEN_WEAK";

/** A typed refusal from the principal model; the code is the stable contract. */
export class PrincipalError extends Error {
  constructor(
    readonly code: PrincipalErrorCode,
    message: string,
  ) {
    super(message);
    this.name = "PrincipalError";
  }
}

const RESOURCE_SET: ReadonlySet<string> = new Set(PRINCIPAL_RESOURCES);
const ACTION_SET: ReadonlySet<string> = new Set(PRINCIPAL_ACTIONS);

/**
 * Parse one scope, or refuse it with `PRINCIPAL_SCOPE_INVALID`.
 *
 * The check is on the whole string: two segments separated by exactly one
 * colon, a known resource, and either `*` or a known action. A trailing or
 * embedded `*` inside a segment (`fragments*`, `*:read`) is not special.
 */
export function parseScope(input: string): Scope {
  if (input === "*") return "*";
  const parts = input.split(":");
  if (parts.length !== 2) {
    throw new PrincipalError(
      "PRINCIPAL_SCOPE_INVALID",
      `scope must be "*", "resource:*" or "resource:action", got ${JSON.stringify(input)}`,
    );
  }
  const resource = parts[0] ?? "";
  const action = parts[1] ?? "";
  if (!RESOURCE_SET.has(resource)) {
    throw new PrincipalError(
      "PRINCIPAL_SCOPE_INVALID",
      `unknown scope resource ${JSON.stringify(resource)} in ${JSON.stringify(input)}`,
    );
  }
  if (action === "*") return `${resource}:*` as Scope;
  if (READ_ONLY_RESOURCES.has(resource) && action !== "read") {
    throw new PrincipalError(
      "PRINCIPAL_SCOPE_INVALID",
      `${JSON.stringify(resource)} has no ${JSON.stringify(action)} route; only "read" is grantable`,
    );
  }
  if (!ACTION_SET.has(action)) {
    throw new PrincipalError(
      "PRINCIPAL_SCOPE_INVALID",
      `unknown scope action ${JSON.stringify(action)} in ${JSON.stringify(input)}`,
    );
  }
  return `${resource}:${action}` as Scope;
}

/**
 * Whether `granted` authorises `required`.
 *
 * Invalid input on either side is `false`, not an exception: a caller that has
 * a malformed grant must be denied, and denial is the safe answer for a
 * predicate a request path consults. `parseScope` remains the strict entry
 * point that refuses a bad grant at the boundary.
 */
export function scopeAllows(granted: string, required: string): boolean {
  let grant: Scope;
  let need: Scope;
  try {
    grant = parseScope(granted);
    need = parseScope(required);
  } catch {
    return false;
  }
  if (grant === "*" || grant === need) return true;
  if (need === "*") return false;
  return grant === `${need.split(":")[0] ?? ""}:*`;
}

/**
 * Refuse an empty scope list or a duplicate-free list with an unknown member.
 * The returned list is deduplicated in first-seen order, so the stored form is
 * canonical without reordering what the caller wrote.
 */
export function normaliseScopes(scopes: readonly string[]): Scope[] {
  if (scopes.length === 0) {
    throw new PrincipalError("PRINCIPAL_INVALID", "a principal needs at least one scope");
  }
  const seen = new Set<Scope>();
  for (const scope of scopes) seen.add(parseScope(scope));
  return [...seen];
}

/** Validate a stored kind; a row written by an older build is not trusted. */
export function assertPrincipalKind(kind: string): asserts kind is PrincipalKind {
  if (!(PRINCIPAL_KINDS as readonly string[]).includes(kind)) {
    throw new PrincipalError("PRINCIPAL_INVALID", `unknown principal kind ${JSON.stringify(kind)}`);
  }
}

/** The minimum length AC3 pins for a bearer token (32 random bytes in base64url). */
export const MIN_TOKEN_LENGTH = 43;

/** The minimum estimated entropy AC3 pins for a bearer token. */
export const MIN_TOKEN_ENTROPY_BITS = 128;

/**
 * An estimate of a token's entropy from its own symbol distribution: the
 * Shannon entropy per character times the length. It is an estimate, not a
 * claim that a string is random — a 43-character token that repeats two symbols
 * scores ~43 bits and is refused. That is the point: a memorable word, a
 * repeated character and a counter padded to 64 characters all fail the floor,
 * while 32 bytes of `crypto.randomBytes` in base64url pass it.
 */
export function estimatedEntropyBits(token: string): number {
  if (token.length === 0) return 0;
  const counts = new Map<string, number>();
  for (const character of token) {
    counts.set(character, (counts.get(character) ?? 0) + 1);
  }
  let perCharacter = 0;
  for (const count of counts.values()) {
    const probability = count / token.length;
    perCharacter -= probability * Math.log2(probability);
  }
  return perCharacter * token.length;
}

/**
 * Refuse a bearer token that is too short or too predictable. The error message
 * names the requirement, never the token: a weak token is still a secret the
 * caller may reuse elsewhere.
 */
export function assertStrongToken(token: string): void {
  const bits = estimatedEntropyBits(token);
  if (token.length < MIN_TOKEN_LENGTH || bits < MIN_TOKEN_ENTROPY_BITS) {
    throw new PrincipalError(
      "AUTH_TOKEN_WEAK",
      `token must be at least ${String(MIN_TOKEN_LENGTH)} characters with at least ` +
        `${String(MIN_TOKEN_ENTROPY_BITS)} estimated bits of entropy ` +
        `(got ${String(token.length)} characters, ${String(Math.floor(bits))} bits)`,
    );
  }
}


/** The one principal a local install has until a token names another. */
export const LOCAL_PRINCIPAL: Principal = Object.freeze({
  id: "local",
  kind: "human",
  ownerId: "local",
});

export class PrincipalConfigError extends Error {
  readonly code = "INVALID_PRINCIPAL";
  constructor(message: string) {
    super(message);
    this.name = "PrincipalConfigError";
  }
}

/**
 * Read the deployment's principal from its environment.
 *
 * `LATENT_OWNER_ID` names the tenant; `LATENT_PRINCIPAL_ID` names the caller;
 * `LATENT_PRINCIPAL_KIND` says what it is. A configuration that would silently
 * promote an agent to a human is refused rather than defaulted: an unknown kind
 * is an error, and a named caller without a kind is refused instead of being
 * treated as the local human. `human` from a token-bearing deployment is
 * `#164`'s decision, not this function's.
 */
export function resolvePrincipal(env: NodeJS.ProcessEnv): Principal {
  const ownerId = (env["LATENT_OWNER_ID"] ?? "").trim();
  const id = (env["LATENT_PRINCIPAL_ID"] ?? "").trim();
  const rawKind = (env["LATENT_PRINCIPAL_KIND"] ?? "").trim().toLowerCase();
  if (rawKind !== "" && !(PRINCIPAL_KINDS as readonly string[]).includes(rawKind)) {
    throw new PrincipalConfigError(
      `LATENT_PRINCIPAL_KIND must be one of ${PRINCIPAL_KINDS.join(", ")}, not ${JSON.stringify(rawKind)}`,
    );
  }
  if (rawKind === "" && id !== "") {
    throw new PrincipalConfigError(
      "LATENT_PRINCIPAL_KIND is required when LATENT_PRINCIPAL_ID names a caller; " +
        "refusing to default a named caller to human",
    );
  }
  const owner = ownerId === "" ? LOCAL_PRINCIPAL.ownerId : ownerId;
  return Object.freeze({
    id: id === "" ? owner : id,
    kind: (rawKind === "" ? LOCAL_PRINCIPAL.kind : rawKind) as PrincipalKind,
    ownerId: owner,
  });
}
