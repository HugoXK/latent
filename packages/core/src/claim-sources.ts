import { createHash } from "node:crypto";
import { DeterministicClaimVerifier, spanHash } from "./verifier.js";
import type { ClaimVerification, ClaimVerifier } from "./verifier.js";
import type { Claim, Source } from "./types.js";

/**
 * The seven source kinds `claim.schema.json` accepts. Kept here as a runtime
 * set because the generated type is erased; the schema remains the authority
 * and `Store.putClaims` validates against it a second time.
 */
export const SOURCE_KINDS: readonly Source["kind"][] = [
  "paper",
  "registry",
  "wiki",
  "dataset",
  "web",
  "expert",
  "experiment",
];

export class ClaimSourceError extends Error {
  constructor(
    readonly code: string,
    message: string,
  ) {
    super(message);
    this.name = "ClaimSourceError";
  }
}

export interface AttachSourceInput {
  kind: string;
  url: string;
  title?: string | null;
  span?: string | null;
  /** Full text the caller fetched; hashed when `snapshot_hash` is absent. */
  content?: string;
  /** Explicit sha256 of the fetched content, 64 lowercase hex characters. */
  snapshot_hash?: string | null;
  accessed_at?: string | null;
  /** When the adapter said the source was published; null means unknown. */
  published_at?: string | null;
  /** The licence the adapter reported for the fetched content. */
  license?: string | null;
  now?: string;
}

export type SnapshotBasis = "explicit" | "content" | "span" | "none";

export interface AttachSourceResult {
  claim: Claim;
  source: Source;
  verification: ClaimVerification;
  promotion: PromotionOutcome;
  snapshot_basis: SnapshotBasis;
}

export interface VerifySourcesResult {
  claim: Claim;
  verification: ClaimVerification;
  promotion: PromotionOutcome;
}

export interface PromotionOutcome {
  /** The status the claim has after this call. */
  status: Claim["status"];
  /** What this call did to the claim. */
  outcome: "verified" | "contradicted" | "unsupported" | "unchanged";
  reason: string;
}

const SHA256 = /^[0-9a-f]{64}$/;
const ISO_DATE_TIME =
  /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:\d{2})$/;

function sha256(value: string): string {
  return createHash("sha256").update(value).digest("hex");
}

/**
 * A veto is a span that actively disagrees with the claim. A span that merely
 * fails to support it is neutral, and must never turn a claim into
 * `contradicted` (#22's rule, reused here).
 *
 * `CONTRADICTED_BY_SPAN:` is the verifier's wrapper when one held span supports
 * and another vetoes (`verifier.ts`). Strip it here: the span still vetoes, so
 * the promotion rule must not fall through to the neutral branch.
 */
function isVeto(reason: string): boolean {
  return (
    reason.startsWith("CONTRADICTED_BY_SPAN") ||
    reason.startsWith("POLARITY_MISMATCH") ||
    reason.startsWith("CHASSIS_MISMATCH") ||
    reason.startsWith("NUMERIC_MISMATCH") ||
    reason.startsWith("UNIT_MISMATCH")
  );
}

function resolveSnapshot(
  input: AttachSourceInput,
  span: string | null,
): { hash: string | null; basis: SnapshotBasis } {
  if (input.snapshot_hash !== undefined && input.snapshot_hash !== null) {
    if (!SHA256.test(input.snapshot_hash)) {
      throw new ClaimSourceError(
        "INVALID_SNAPSHOT_HASH",
        `snapshot_hash must be a lowercase sha256 (64 hex characters), got ${JSON.stringify(input.snapshot_hash)}`,
      );
    }
    return { hash: input.snapshot_hash, basis: "explicit" };
  }
  if (input.content !== undefined) {
    if (typeof input.content !== "string") {
      throw new ClaimSourceError("INVALID_CONTENT", "content must be a string");
    }
    return { hash: sha256(input.content), basis: "content" };
  }
  if (span !== null) {
    // The excerpt the verifier actually judged is the reproducible evidence.
    // A caller who needs the whole page bound can pass `content` or an explicit
    // `snapshot_hash`; both are recorded by `snapshot_basis`.
    return { hash: sha256(span), basis: "span" };
  }
  return { hash: null, basis: "none" };
}

function validateInput(input: AttachSourceInput): {
  kind: Source["kind"];
  url: string;
  span: string | null;
  accessedAt: string;
} {
  const kind = input.kind;
  if (!SOURCE_KINDS.includes(kind as Source["kind"])) {
    throw new ClaimSourceError(
      "INVALID_SOURCE_KIND",
      `kind must be one of ${SOURCE_KINDS.join(", ")}, got ${JSON.stringify(kind)}`,
    );
  }
  const url = typeof input.url === "string" ? input.url.trim() : "";
  if (url === "") {
    throw new ClaimSourceError("SOURCE_URL_REQUIRED", "url must not be empty");
  }
  const span =
    typeof input.span === "string" && input.span.trim() !== ""
      ? input.span.trim()
      : null;
  const accessedAt =
    input.accessed_at ?? input.now ?? new Date().toISOString();
  if (!ISO_DATE_TIME.test(accessedAt)) {
    throw new ClaimSourceError(
      "INVALID_ACCESSED_AT",
      `accessed_at must be an ISO date-time, got ${JSON.stringify(accessedAt)}`,
    );
  }
  return { kind: kind as Source["kind"], url, span, accessedAt };
}

/**
 * The promotion rule, in one place. `verified` is a property of the evidence,
 * so the verifier must be shown the claim as if it were verified (its public
 * contract is otherwise "demote only"). A supporting span promotes only when a
 * snapshot hash binds it; a veto demotes to `contradicted`; anything else is
 * left where it was, because "the span did not help" is not evidence against
 * the claim.
 */
async function judge(
  claim: Claim,
  sources: Source[],
  verifier: ClaimVerifier,
): Promise<{ verification: ClaimVerification; promotion: PromotionOutcome }> {
  const probe: Claim = { ...claim, status: "verified", sources };
  const verification = await verifier.verify(probe);
  if (verification.supported) {
    // `claim.schema.json` allOf/1: a grade-C claim is not evidence yet. Do not
    // write a row the schema refuses; say why instead.
    if (claim.confidence_basis === "C") {
      return {
        verification,
        promotion: {
          status: claim.status,
          outcome: "unchanged",
          reason:
            "C_CANNOT_BE_VERIFIED: a grade-C claim must be re-characterised before it can be verified",
        },
      };
    }
    const bound = sources.every(
      (source) =>
        typeof source.snapshot_hash === "string" &&
        SHA256.test(source.snapshot_hash),
    );
    if (!bound) {
      return {
        verification,
        promotion: {
          status: claim.status,
          outcome: "unchanged",
          reason:
            "SNAPSHOT_REQUIRED: the span supports the claim, but a verified claim needs a snapshot_hash on every source",
        },
      };
    }
    return {
      verification,
      promotion: {
        status: "verified",
        outcome: "verified",
        reason: "span supports the claim and a snapshot binds the source",
      },
    };
  }
  if (isVeto(verification.reason)) {
    return {
      verification,
      promotion: {
        status: "contradicted",
        outcome: "contradicted",
        reason: verification.reason,
      },
    };
  }
  // A claim that was already `verified` and no longer has support is demoted,
  // exactly as `applyVerification` would demote it. A claim that was never
  // verified is left alone: a neutral span is not a contradiction.
  if (claim.status === "verified") {
    return {
      verification,
      promotion: {
        status: "unsupported",
        outcome: "unsupported",
        reason: verification.reason,
      },
    };
  }
  return {
    verification,
    promotion: {
      status: claim.status,
      outcome: "unchanged",
      reason: verification.reason,
    },
  };
}

/**
 * The source whose span the verifier actually vetoed. `judge` runs over every
 * held span, so the contradictory row must name the source that supplied the
 * veto span, not "whatever source was passed in". A verifier that omits
 * `span_hash` is still unambiguous when the claim holds one span.
 */
function vetoingSource(
  sources: Source[],
  verification: ClaimVerification,
): Source | null {
  const withSpan = sources.filter(
    (source) => typeof source.span === "string" && source.span.trim() !== "",
  );
  if (verification.span_hash !== null) {
    const match = withSpan.find(
      (source) => spanHash(source.span as string) === verification.span_hash,
    );
    if (match) return match;
  }
  return withSpan.length === 1 ? withSpan[0]! : null;
}

/**
 * `#546`: a contradicted claim must name the source the veto came from. The
 * verifier is asked to carry `span_hash`; `vetoingSource` resolves it, and with
 * exactly one spanned source that one is unambiguous. More than one is a guess,
 * and the guess used to be "the source just attached" -- which may be the
 * supporting one, so the wrong row landed in `claim.contradictions`. That case
 * is refused before any write. With no spanned source there is nothing to
 * disambiguate, so the caller's fallback is kept: a spanless claim must stay
 * contradictable (`docs/decisions/0036-contradicted-claim-blocks-brief.md`).
 */
function attributedVeto(
  veto: Source | null,
  promotion: PromotionOutcome,
  sources: Source[],
  fallback: Source | null,
): Source | null {
  if (promotion.outcome !== "contradicted" || veto !== null) return veto;
  const spanned = sources.filter(
    (source) => typeof source.span === "string" && source.span.trim() !== "",
  ).length;
  if (spanned === 0) return fallback;
  throw new ClaimSourceError(
    "VETO_SOURCE_UNKNOWN",
    `the verifier returned a veto without a span_hash and the claim holds ${spanned} spanned sources; only a claim with no spanned source falls back to the attached row, so a veto over more than one must name its span`,
  );
}

function applyPromotion(
  claim: Claim,
  source: Source | null,
  verification: ClaimVerification,
  promotion: PromotionOutcome,
): Claim {
  if (promotion.outcome === "verified") {
    return {
      ...claim,
      status: "verified",
      verifier: verification.verifier,
      verified_at: verification.checked_at,
    };
  }
  if (promotion.outcome === "unsupported") {
    return {
      ...claim,
      status: "unsupported",
      verifier: verification.verifier,
      verified_at: verification.checked_at,
    };
  }
  if (promotion.outcome === "contradicted") {
    const contradictions = [...(claim.contradictions ?? [])];
    if (
      source !== null &&
      !contradictions.some((item) => item.url === source.url)
    ) {
      contradictions.push(source);
    }
    return {
      ...claim,
      status: "contradicted",
      contradictions,
      verifier: verification.verifier,
      verified_at: verification.checked_at,
    };
  }
  return { ...claim, verifier: claim.verifier ?? null };
}

/**
 * Attach one source to a claim, then judge it. This is the only path that can
 * move a claim to `verified`: `develop()` creates claims with no sources, and
 * the verifier by design demotes rather than promotes.
 *
 * The verifier's clock is its own so a fixture can pin it.
 */
export async function attachClaimSource(
  claim: Claim,
  input: AttachSourceInput,
  options: { verifier?: ClaimVerifier } = {},
): Promise<AttachSourceResult> {
  const { kind, url, span, accessedAt } = validateInput(input);
  const snapshot = resolveSnapshot(input, span);
  const source: Source = {
    kind,
    url,
    title: input.title ?? null,
    span,
    snapshot_hash: snapshot.hash,
    accessed_at: accessedAt,
    published_at: input.published_at ?? null,
    license: input.license ?? null,
  };
  const sources = [...claim.sources, source];
  const verifier = options.verifier ?? new DeterministicClaimVerifier();
  const { verification, promotion } = await judge(claim, sources, verifier);
  const next = applyPromotion(
    claim,
    attributedVeto(vetoingSource(sources, verification), promotion, sources, source),
    verification,
    promotion,
  );
  return {
    claim: { ...next, sources },
    source,
    verification,
    promotion,
    snapshot_basis: snapshot.basis,
  };
}

/**
 * Re-run the verifier over the sources a claim already holds. Used after a
 * source changes (#26): a claim that no longer has support is demoted, and one
 * whose new span supports it is promoted, under the same rule as attach.
 */
export async function verifyClaimSources(
  claim: Claim,
  options: { verifier?: ClaimVerifier } = {},
): Promise<VerifySourcesResult> {
  const verifier = options.verifier ?? new DeterministicClaimVerifier();
  const { verification, promotion } = await judge(
    claim,
    claim.sources,
    verifier,
  );
  const next = applyPromotion(
    claim,
    attributedVeto(
      vetoingSource(claim.sources, verification),
      promotion,
      claim.sources,
      null,
    ),
    verification,
    promotion,
  );
  return { claim: next, verification, promotion };
}

/** The ledger event payload for an attached source, with no raw text. */
export function sourceEventPayload(
  source: Source,
  verification: ClaimVerification,
): Record<string, unknown> {
  return {
    source_kind: source.kind,
    source_url_hash: sha256(source.url),
    span_hash: source.span ? spanHash(source.span) : null,
    snapshot_hash: source.snapshot_hash ?? null,
    verifier: verification.verifier,
    supported: verification.supported,
    reason: verification.reason,
  };
}
