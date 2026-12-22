import { createHash } from "node:crypto";

import type { PrincipalKind } from "./principal.js";
import type { IdeaStatus } from "./types.js";

/**
 * Resurfacing: which unfinished idea deserves attention, and why.
 *
 * The ranker is deliberately a pure function of data the caller already has.
 * It does not read the store, does not call a model, and does not send
 * anything: a recommendation the user cannot check is noise, and a
 * recommendation the system cannot explain is not reviewable.
 *
 * `score = relevance x recency x unresolved`, where every factor is also
 * returned in `evidence`, so the number can be reproduced instead of trusted.
 */

/** How fast an untouched idea loses urgency. Two weeks halves the score. */
export const RESURFACING_HALF_LIFE_DAYS = 14;

/**
 * Statuses that are finished, one way or another. A briefed or learned idea
 * has already been compiled; a killed one is closed on purpose. Neither is
 * "resurfaced" — surfacing them would be reminding the user of work that is
 * done, which is exactly the notification noise #199 rules out.
 */
export const RESOLVED_STATUSES: readonly IdeaStatus[] = [
  "briefed",
  "learned",
  "killed",
];

/** The smallest shape the ranker needs. It accepts a full `Idea` too. */
export interface ResurfacingCandidate {
  id: string;
  title: string;
  status: IdeaStatus;
  updated_at: string;
  open_questions?: number;
  unresolved_claims?: number;
  /**
   * How much this idea matters to the current goal, in `[0, 1]`. The ranker
   * has no honest way to invent this, so an absent value is `1` (neutral
   * weight) rather than a guess dressed up as a signal.
   */
  relevance?: number;
}

export interface ResurfacingEvidence {
  relevance: number;
  recency: number;
  unresolved: number;
  age_days: number;
  unresolved_questions: number;
  unresolved_claims: number;
}

export interface ResurfacingRecommendation {
  idea_id: string;
  title: string;
  score: number;
  /** One sentence naming the title, what is unresolved and how stale it is. */
  reason: string;
  /** The exact inputs to `score`. A reader can recompute it. */
  evidence: ResurfacingEvidence;
}

export interface RankResurfacingInput {
  now: string | Date;
  ideas: readonly ResurfacingCandidate[];
  /** Keep only the top N. Absent means every eligible idea, ranked. */
  limit?: number;
}

function toDate(value: string | Date, label: string): number {
  const time = value instanceof Date ? value.getTime() : Date.parse(value);
  if (!Number.isFinite(time)) {
    throw new TypeError(`${label} is not a valid timestamp: ${String(value)}`);
  }
  return time;
}

const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * Rank ideas by how much they need a person's attention now.
 *
 * Excluded, not merely down-ranked: resolved statuses, and ideas with nothing
 * unresolved. An idea with no open question and no unverified claim has no
 * reason to interrupt anyone, so it produces no recommendation at all.
 */
export function rankResurfacing(
  input: RankResurfacingInput,
): ResurfacingRecommendation[] {
  const now = toDate(input.now, "now");
  if (input.limit !== undefined && (!Number.isInteger(input.limit) || input.limit < 0)) {
    throw new RangeError(`limit must be a non-negative integer: ${String(input.limit)}`);
  }

  const recommendations: ResurfacingRecommendation[] = [];

  for (const idea of input.ideas) {
    if (RESOLVED_STATUSES.includes(idea.status)) continue;

    const relevance = idea.relevance ?? 1;
    if (!(relevance >= 0 && relevance <= 1)) {
      throw new RangeError(
        `relevance for ${idea.id} must be within [0, 1]: ${String(relevance)}`,
      );
    }

    const unresolvedQuestions = idea.open_questions ?? 0;
    const unresolvedClaims = idea.unresolved_claims ?? 0;
    const unresolved = unresolvedQuestions + unresolvedClaims;
    if (unresolved <= 0) continue;

    const updatedAt = toDate(idea.updated_at, `updated_at for ${idea.id}`);
    const ageDays = Math.max(0, (now - updatedAt) / DAY_MS);
    const recency = 0.5 ** (ageDays / RESURFACING_HALF_LIFE_DAYS);

    const evidence: ResurfacingEvidence = {
      relevance,
      recency,
      unresolved,
      age_days: ageDays,
      unresolved_questions: unresolvedQuestions,
      unresolved_claims: unresolvedClaims,
    };

    recommendations.push({
      idea_id: idea.id,
      title: idea.title,
      score: relevance * recency * unresolved,
      reason:
        `${idea.title} is unresolved: ${unresolvedQuestions} open question(s), ` +
        `${unresolvedClaims} unresolved claim(s), untouched for ${ageDays.toFixed(1)} day(s).`,
      evidence,
    });
  }

  recommendations.sort(
    (a, b) => b.score - a.score || a.idea_id.localeCompare(b.idea_id),
  );

  return input.limit === undefined
    ? recommendations
    : recommendations.slice(0, input.limit);
}

/**
 * `#714`: the telemetry primitive for a weekly digest. Surfacing an idea and the
 * person's accept/ignore decision are separate append-only events. The stable id
 * is deterministic for one `(owner, digest window, idea)` item, so a retry is
 * recognisable across processes and the replay can pair a decision with the
 * showing it answers.
 */
export type ResurfacingDecision = "accepted" | "ignored";

export type ResurfacingDecisionEventType =
  | "resurface.accepted"
  | "resurface.ignored";

export type ResurfacingEventType =
  | "resurface.shown"
  | ResurfacingDecisionEventType;

export const RESURFACING_DECISION_EVENTS: Record<
  ResurfacingDecision,
  ResurfacingDecisionEventType
> = {
  accepted: "resurface.accepted",
  ignored: "resurface.ignored",
};

export interface ResurfacingEventData {
  readonly owner_id: string;
  readonly idea_id: string;
  readonly digest_window: string;
  readonly stable_id: string;
  readonly principal_id: string;
  readonly principal_kind: PrincipalKind;
}

export interface ResurfacingEventResult {
  readonly event_id: string;
  readonly type: ResurfacingEventType;
  readonly stable_id: string;
}

export interface ResurfacingMetricsOptions {
  /** Count only events for this digest window; absent means all windows. */
  readonly digestWindow?: string;
}

export interface ResurfacingMetrics {
  readonly shown: number;
  readonly accepted: number;
  readonly ignored: number;
  readonly accept_rate: number;
  readonly sample_size: number;
}

/** The stable id of one `(owner, digest window, idea)` digest item. */
export function resurfacingStableId(
  ownerId: string,
  digestWindow: string,
  ideaId: string,
): string {
  const digest = createHash("sha256")
    .update(JSON.stringify([ownerId, digestWindow, ideaId]))
    .digest("hex");
  return `rsf_${digest}`;
}

/** One row as the store returns it, narrowed to what the replay reads. */
export interface ResurfacingRecordedEvent {
  readonly type: string;
  readonly at: string;
  readonly data?: unknown;
}

function asObject(data: unknown): Record<string, unknown> | null {
  return data !== null && typeof data === "object"
    ? (data as Record<string, unknown>)
    : null;
}

function isResurfacingDecisionType(
  type: string,
): type is ResurfacingDecisionEventType {
  return type === "resurface.accepted" || type === "resurface.ignored";
}

function sameDigestWindow(
  event: ResurfacingRecordedEvent,
  digestWindow: string | undefined,
): boolean {
  if (digestWindow === undefined) return true;
  return asObject(event.data)?.digest_window === digestWindow;
}

function roundedRate(numerator: number, denominator: number): number {
  if (denominator === 0) return 0;
  return Math.round((numerator / denominator) * 10_000) / 10_000;
}

/**
 * Derive the weekly-digest counts from the event log.
 *
 * The denominator is the set of items actually shown in the window. A decision
 * is paired by `stable_id` and only the latest decision for that item counts, so
 * a replayed or re-sent row can never push the accepted count above the shown
 * count. An item shown with no decision is still in the sample; a zero-accepted
 * window therefore reports `accepted: 0` with its real `sample_size`.
 */
export function resurfacingMetrics(
  events: readonly ResurfacingRecordedEvent[],
  options: ResurfacingMetricsOptions = {},
): ResurfacingMetrics {
  const digestWindow = options.digestWindow;
  const shownIds = new Set<string>();
  const latest = new Map<
    string,
    { atMs: number; order: number; type: ResurfacingDecisionEventType }
  >();

  // Every showing is known before a decision is paired, so row order cannot
  // change the result. A malformed showing still occupies a denominator slot
  // and can never be matched by a decision, which keeps the rate honest.
  events.forEach((event, index) => {
    if (event.type !== "resurface.shown") return;
    if (!sameDigestWindow(event, digestWindow)) return;
    const stableId = asObject(event.data)?.stable_id;
    shownIds.add(
      typeof stableId === "string" ? stableId : `unpaired-shown:${index}`,
    );
  });

  events.forEach((event, index) => {
    if (!isResurfacingDecisionType(event.type)) return;
    if (!sameDigestWindow(event, digestWindow)) return;
    const stableId = asObject(event.data)?.stable_id;
    if (typeof stableId !== "string" || !shownIds.has(stableId)) return;
    const atMs = Date.parse(event.at);
    if (!Number.isFinite(atMs)) return;
    const current = latest.get(stableId);
    if (
      current === undefined ||
      atMs > current.atMs ||
      (atMs === current.atMs && index > current.order)
    ) {
      latest.set(stableId, { atMs, order: index, type: event.type });
    }
  });

  let accepted = 0;
  let ignored = 0;
  for (const decision of latest.values()) {
    if (decision.type === "resurface.accepted") accepted += 1;
    else ignored += 1;
  }

  const shown = shownIds.size;
  return {
    shown,
    accepted,
    ignored,
    accept_rate: roundedRate(accepted, shown),
    sample_size: shown,
  };
}
