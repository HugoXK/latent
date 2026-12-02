import { applyVerification, spanHash } from "./verifier.js";
import type { ClaimVerification, ClaimVerifier } from "./verifier.js";
import type { Claim, Source } from "./types.js";

/**
 * A verified claim cited a source the version cannot resolve (#174). The version
 * is the thing a later read re-checks, so a source without a snapshot would make
 * "the same text" unprovable from the first day.
 */
export class SnapshotRequiredError extends Error {
  readonly code = "SNAPSHOT_REQUIRED";

  constructor(
    readonly claim_id: string,
    readonly url: string,
  ) {
    super(
      `SNAPSHOT_REQUIRED: verified claim ${claim_id} cites ${url} without a snapshot_hash`,
    );
    this.name = "SnapshotRequiredError";
  }
}

/**
 * Refuse a verified claim whose sources cannot be resolved to a snapshot. An
 * `inferred` or `unknown` claim may still carry an unresolved source: it never
 * claimed to be evidence.
 */
export function requireSnapshots(claim: Claim): void {
  if (claim.status !== "verified") return;
  for (const source of claim.sources) {
    if (!source.snapshot_hash) {
      throw new SnapshotRequiredError(claim.id, source.url);
    }
  }
}

export interface ClaimSourceSnapshot {
  kind: Source["kind"];
  url: string;
  span_hash: string | null;
  snapshot_hash: string | null;
}

export interface ClaimSnapshot {
  claim_id: string;
  version: string;
  created_at: string;
  sources: ClaimSourceSnapshot[];
}

export type SourceChangeCode =
  | "SPAN_CHANGED"
  | "SNAPSHOT_CHANGED"
  | "REMOVED"
  | "ADDED";

export interface SourceChange {
  code: SourceChangeCode;
  url: string;
}

export function snapshotClaim(
  claim: Claim,
  now = new Date().toISOString(),
): ClaimSnapshot {
  requireSnapshots(claim);
  const sources = claim.sources.map((source) => ({
    kind: source.kind,
    url: source.url,
    span_hash: source.span ? spanHash(source.span) : null,
    snapshot_hash: source.snapshot_hash ?? null,
  }));
  return {
    claim_id: claim.id,
    version: spanHash(JSON.stringify(sources)),
    created_at: now,
    sources,
  };
}

export function detectSourceChanges(
  snapshot: ClaimSnapshot,
  current: Source[],
): SourceChange[] {
  const changes: SourceChange[] = [];
  const currentByUrl = new Map(current.map((source) => [source.url, source]));
  const snapshotUrls = new Set(snapshot.sources.map((source) => source.url));

  for (const source of snapshot.sources) {
    const next = currentByUrl.get(source.url);
    if (!next) {
      changes.push({ code: "REMOVED", url: source.url });
      continue;
    }
    const nextSpan = next.span ? spanHash(next.span) : null;
    if (nextSpan !== source.span_hash) {
      changes.push({ code: "SPAN_CHANGED", url: source.url });
      continue;
    }
    if ((next.snapshot_hash ?? null) !== source.snapshot_hash) {
      changes.push({ code: "SNAPSHOT_CHANGED", url: source.url });
    }
  }

  for (const source of current) {
    if (!snapshotUrls.has(source.url)) {
      changes.push({ code: "ADDED", url: source.url });
    }
  }
  return changes;
}

export interface ReverifyResult {
  claim: Claim;
  changes: SourceChange[];
  verification: ClaimVerification | null;
}

/**
 * Re-verify only when a source span, snapshot or URL set changed. A changed
 * source is a new head: the previous PASS is not carried over.
 */
export async function reverifyClaim(
  claim: Claim,
  snapshot: ClaimSnapshot,
  verifier: ClaimVerifier,
): Promise<ReverifyResult> {
  const changes = detectSourceChanges(snapshot, claim.sources);
  if (changes.length === 0) {
    return { claim, changes, verification: null };
  }
  const verification = await verifier.verify(claim);
  return {
    claim: applyVerification(claim, verification),
    changes,
    verification,
  };
}
