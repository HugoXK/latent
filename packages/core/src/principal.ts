/**
 * Who is asking (#164, consumed by #165/#166/#167/#168).
 *
 * Latent has exactly one trust boundary today: the local process. The server and
 * the CLI run as the person who installed them, so `local` is a *human* principal
 * and owns everything the process writes. That is a fact about the deployment, not
 * a guess: there is no network caller, no shared daemon and no hosted tenant.
 *
 * `#164` adds the transport half — hashed bearer tokens and a scope grammar — and
 * replaces `resolvePrincipal` with a lookup. Everything downstream of this module
 * already receives `{id, kind, ownerId}` and must not be rewritten then: the
 * signatures here are the seams the later wave plugs into.
 *
 * `kind` is deliberately not read from the request. A caller that could label
 * itself `human` would make the human-only rules in `#166`/`#167` decorative; the
 * kind comes from the deployment (a configured token is an agent, a local process
 * is a human), and a test injects the principal it wants through the server's
 * option seam.
 */
export type PrincipalKind = "human" | "agent" | "service";

export interface Principal {
  /** Stable identity for audit rows. */
  readonly id: string;
  /** What the caller is; only `human` may pass or waive a hard gate. */
  readonly kind: PrincipalKind;
  /** The tenant every store row is scoped to. */
  readonly ownerId: string;
}

/** The one principal a local install has until `#164` lands. */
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

const KINDS: readonly PrincipalKind[] = ["human", "agent", "service"];

/**
 * Read the deployment's principal from its environment.
 *
 * `LATENT_OWNER_ID` names the tenant; `LATENT_PRINCIPAL_ID` names the caller;
 * `LATENT_PRINCIPAL_KIND` says what it is. A configuration that would silently
 * promote an agent to a human is refused rather than defaulted: an unknown kind
 * is an error, and `human` from a token-bearing deployment is `#164`'s decision,
 * not this function's.
 */
export function resolvePrincipal(env: NodeJS.ProcessEnv): Principal {
  const ownerId = (env["LATENT_OWNER_ID"] ?? "").trim();
  const id = (env["LATENT_PRINCIPAL_ID"] ?? "").trim();
  const rawKind = (env["LATENT_PRINCIPAL_KIND"] ?? "").trim().toLowerCase();
  if (rawKind !== "" && !KINDS.includes(rawKind as PrincipalKind)) {
    throw new PrincipalConfigError(
      `LATENT_PRINCIPAL_KIND must be one of ${KINDS.join(", ")}, not ${JSON.stringify(rawKind)}`,
    );
  }
  const owner = ownerId === "" ? LOCAL_PRINCIPAL.ownerId : ownerId;
  return Object.freeze({
    id: id === "" ? owner : id,
    kind: (rawKind === "" ? LOCAL_PRINCIPAL.kind : rawKind) as PrincipalKind,
    ownerId: owner,
  });
}
