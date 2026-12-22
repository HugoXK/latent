import type { Idea } from "./types.js";
import {
  resurfacingMetrics,
  type ResurfacingMetrics,
  type ResurfacingRecordedEvent,
} from "./resurfacing.js";

/**
 * `#712`: the weekly-digest acceptance harness measures resurfacing from the
 * `#714` event log, not from mutable state. These are the deterministic pieces:
 * a week derived from the injected clock, a per-owner report, and the guard that
 * makes a digest that edits an idea a failure instead of a quiet change.
 */
export interface ResurfacingEvalOptions {
  /** The instant the weekly digest is evaluated at. */
  readonly now: Date;
  /** The exact `digest_window`; defaults to the ISO week of `now` in UTC. */
  readonly digestWindow?: string;
}

export interface ResurfacingUserReport extends ResurfacingMetrics {
  readonly owner_id: string;
  readonly digest_window: string;
  /** True when the owner had at least one uniquely shown item in the window. */
  readonly active: boolean;
}

export interface ResurfacingEvalReport {
  readonly generated_at: string;
  readonly digest_window: string;
  readonly users: readonly ResurfacingUserReport[];
  readonly active_users: number;
  readonly shown: number;
  readonly accepted: number;
  readonly ignored: number;
  readonly accept_rate: number;
  readonly sample_size: number;
}

/**
 * The weekly digest window for a clock. It is the UTC ISO week, `YYYY-Www`, so
 * two machines in different zones reading the same injected instant agree. The
 * events themselves remain the source of truth for what was shown.
 */
export function resurfacingDigestWindow(now: Date): string {
  if (Number.isNaN(now.getTime())) {
    throw new RangeError("resurfacingDigestWindow needs a valid now");
  }
  const date = new Date(
    Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()),
  );
  const day = date.getUTCDay() || 7;
  date.setUTCDate(date.getUTCDate() + 4 - day);
  const year = date.getUTCFullYear();
  const yearStart = new Date(Date.UTC(year, 0, 1));
  const week = Math.ceil(
    ((date.getTime() - yearStart.getTime()) / 86_400_000 + 1) / 7,
  );
  return `${year}-W${String(week).padStart(2, "0")}`;
}

function eventOwner(event: ResurfacingRecordedEvent): string {
  const data = event.data;
  if (data === null || typeof data !== "object") return "unknown";
  const owner = (data as Record<string, unknown>)["owner_id"];
  return typeof owner === "string" && owner.trim() !== "" ? owner : "unknown";
}

const RESURFACING_EVENT_TYPES: ReadonlySet<string> = new Set([
  "resurface.shown",
  "resurface.accepted",
  "resurface.ignored",
]);

function roundedRate(numerator: number, denominator: number): number {
  if (denominator === 0) return 0;
  return Math.round((numerator / denominator) * 10_000) / 10_000;
}

/**
 * Replay the resurfacing log per owner. The input can be a synthetic history or
 * the store's rows: a `#714` event carries its `owner_id`, and the stable id
 * already includes it, so one owner's showing can never pair with another's
 * decision. Decisions without a matching showing are not in the denominator and
 * are not counted, which makes a zero-accepted window report its real sample.
 */
export function resurfacingEvalReport(
  events: readonly ResurfacingRecordedEvent[],
  options: ResurfacingEvalOptions,
): ResurfacingEvalReport {
  if (Number.isNaN(options.now.getTime())) {
    throw new RangeError("resurfacingEvalReport needs a valid now");
  }
  const digestWindow =
    options.digestWindow ?? resurfacingDigestWindow(options.now);

  const byOwner = new Map<string, ResurfacingRecordedEvent[]>();
  for (const event of events) {
    if (!RESURFACING_EVENT_TYPES.has(event.type)) continue;
    const owner = eventOwner(event);
    const rows = byOwner.get(owner);
    if (rows === undefined) byOwner.set(owner, [event]);
    else rows.push(event);
  }

  const users: ResurfacingUserReport[] = [...byOwner.entries()]
    .sort(([left], [right]) => left.localeCompare(right))
    .map(([ownerId, ownerEvents]) => {
      const metrics = resurfacingMetrics(ownerEvents, { digestWindow });
      return {
        owner_id: ownerId,
        digest_window: digestWindow,
        ...metrics,
        active: metrics.sample_size > 0,
      };
    });

  let shown = 0;
  let accepted = 0;
  let ignored = 0;
  for (const user of users) {
    shown += user.shown;
    accepted += user.accepted;
    ignored += user.ignored;
  }

  return {
    generated_at: options.now.toISOString(),
    digest_window: digestWindow,
    users,
    active_users: users.filter((user) => user.active).length,
    shown,
    accepted,
    ignored,
    accept_rate: roundedRate(accepted, shown),
    sample_size: shown,
  };
}

/** One idea's state, captured so a digest can be proved not to have edited it. */
export interface ResurfacingIdeaState {
  readonly id: string;
  readonly state: string;
}

export function resurfacingIdeaState(idea: Idea): ResurfacingIdeaState {
  return { id: idea.id, state: JSON.stringify(idea) };
}

export class ResurfacingSilentEditError extends Error {
  readonly idea_ids: readonly string[];

  constructor(ideaIds: readonly string[]) {
    super(`resurfacing changed idea state silently: ${ideaIds.join(", ")}`);
    this.name = "ResurfacingSilentEditError";
    this.idea_ids = ideaIds;
  }
}

/**
 * Fail when a digest changed, added or removed any idea. A resurfacing showing
 * is telemetry; the idea's own status, version, content and timestamps must be
 * exactly what they were before the digest ran.
 */
export function assertNoSilentResurfacingEdits(
  before: readonly ResurfacingIdeaState[],
  after: readonly ResurfacingIdeaState[],
): void {
  const beforeById = new Map(before.map((idea) => [idea.id, idea.state]));
  const afterById = new Map(after.map((idea) => [idea.id, idea.state]));
  const changed = [...new Set([...beforeById.keys(), ...afterById.keys()])]
    .sort()
    .filter((id) => beforeById.get(id) !== afterById.get(id));
  if (changed.length > 0) {
    throw new ResurfacingSilentEditError(changed);
  }
}
