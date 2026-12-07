/**
 * `#194`: reconstruction quality from behaviour, not from opinion.
 *
 * The denominator is `reconstruction.shown`: a rate over a denominator of accepts
 * is a rate that can only go up when the gate gets stricter, which is the
 * measurement bug this module exists to avoid.
 *
 * Nothing here invents history. An event outside the window is not counted, and a
 * small sample is reported as small (`low_sample`) with a note, never smoothed
 * over.
 */

/** One row as `store.listEvents` returns it; only `type`, `at` and `data` are read. */
export interface RecordedEvent {
  readonly type: string;
  readonly at: string;
  readonly data?: unknown;
}

/**
 * A window the function cannot read truthfully. The arithmetic below turns a bad
 * `windowDays` or an invalid `now` into `NaN` (or `-Infinity`), which silently
 * widens the window to all of history; refusing the input is the only honest
 * answer, and naming the value is what makes the message actionable.
 */
export class ReconstructionWindowError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ReconstructionWindowError";
  }
}

export interface ReconstructionWindow {
  /** Days of history to read, counted back from `now`. Inclusive at the start. */
  readonly windowDays: number;
  /** The right-hand edge; a parameter so a test does not depend on the clock. */
  readonly now?: Date;
}

export interface ReconstructionMetrics {
  readonly shown: number;
  readonly accepted: number;
  readonly kept: number;
  readonly edited: number;
  readonly deleted: number;
  readonly accept_rate: number;
  readonly keep_rate: number;
  readonly sample_size: number;
  readonly low_sample: boolean;
  /** `low_sample` is disclosed here; the string is user-facing (Chinese, per the card). */
  readonly bias_note: string;
  /** Mean `diff_size` over the edits that carried one; `null` when none did. */
  readonly mean_edit_size: number | null;
}

const DAY_MS = 86_400_000;

/** The sample size below which a rate is a direction, not a measurement. */
export const LOW_SAMPLE_THRESHOLD = 30;

const LOW_SAMPLE_NOTE = "样本不足，仅作方向参考";
const BIAS_NOTE = "自选样本：展示与否由用户决定，缺对照组，accept 率偏向愿意继续的人";

function isRecordedType(type: string): boolean {
  return (
    type === "reconstruction.shown" ||
    type === "reconstruction.accepted" ||
    type === "reconstruction.kept" ||
    type === "reconstruction.edited" ||
    type === "reconstruction.deleted"
  );
}

function diffSizeOf(event: RecordedEvent): number | null {
  const data = event.data;
  if (data === null || typeof data !== "object") return null;
  const raw = (data as { diff_size?: unknown }).diff_size;
  return typeof raw === "number" && Number.isFinite(raw) && raw >= 0 ? raw : null;
}

/** Ratio rounded to 4 places so the JSON output is stable across runs. */
function rate(numerator: number, denominator: number): number {
  if (denominator === 0) return 0;
  return Math.round((numerator / denominator) * 10_000) / 10_000;
}

/** The window edges are inclusive; a corrupt `at` is skipped rather than counted. */
function insideWindow(event: RecordedEvent, startMs: number, nowMs: number): number | null {
  const atMs = Date.parse(event.at);
  if (!Number.isFinite(atMs) || atMs < startMs || atMs > nowMs) return null;
  return atMs;
}

function asObject(data: unknown): Record<string, unknown> | null {
  return data !== null && typeof data === "object" ? (data as Record<string, unknown>) : null;
}

/**
 * The `reconstruction_id`s a `shown` event puts in the denominator: one per
 * variant, so an idea with three variants offered three chances to be accepted.
 * A row whose payload cannot be read still counts once, under a synthetic id, so
 * it can never be matched by a decision and can never push a rate above one.
 */
function shownIdsOf(event: RecordedEvent, index: number): string[] {
  const data = asObject(event.data);
  const ideaId = typeof data?.idea_id === "string" ? data.idea_id : undefined;
  const variants = Array.isArray(data?.variants)
    ? data.variants.filter((variant): variant is string => typeof variant === "string")
    : [];
  if (ideaId !== undefined && variants.length > 0) {
    return variants.map((variant) => `${ideaId}#${variant}`);
  }
  const id = typeof data?.reconstruction_id === "string" ? data.reconstruction_id : undefined;
  return [id ?? `unpaired-shown:${index}`];
}

function decisionIdOf(event: RecordedEvent): string | null {
  const data = asObject(event.data);
  if (typeof data?.reconstruction_id === "string") return data.reconstruction_id;
  if (typeof data?.idea_id === "string" && typeof data?.variant === "string") {
    return `${data.idea_id}#${data.variant}`;
  }
  return null;
}

/**
 * Counts the reconstruction events inside the window and derives the rates.
 *
 * Decisions are paired by `reconstruction_id`, and only the latest decision per
 * id counts: a command run twice must not double a numerator against a
 * denominator it does not touch, and a person who accepts and then deletes is one
 * decision, not one accept and one delete. This is the pairing the bias note
 * describes; the window is read per id, so a decision whose showing fell outside
 * the window is not counted either.
 */
export function reconstructionMetrics(
  events: readonly RecordedEvent[],
  window: ReconstructionWindow,
): ReconstructionMetrics {
  const windowDays = window.windowDays;
  if (!Number.isInteger(windowDays) || windowDays < 1) {
    throw new ReconstructionWindowError(
      `windowDays must be a positive integer, got ${String(windowDays)}`,
    );
  }
  if (!Number.isFinite(windowDays * DAY_MS)) {
    throw new ReconstructionWindowError(
      `windowDays is too large to form a window, got ${String(windowDays)}`,
    );
  }
  const now = window.now ?? new Date();
  if (!Number.isFinite(now.getTime())) {
    throw new ReconstructionWindowError(
      `now must be a valid Date, got ${String(now)}`,
    );
  }
  const nowMs = now.getTime();
  const startMs = nowMs - windowDays * DAY_MS;

  const shownIds = new Set<string>();
  const latest = new Map<
    string,
    { atMs: number; order: number; type: string; diffSize: number | null }
  >();

  // Two passes: every showing is known before a decision is paired against it, so
  // the result does not depend on the order two rows happen to be written in.
  events.forEach((event, index) => {
    if (event.type !== "reconstruction.shown") return;
    if (insideWindow(event, startMs, nowMs) === null) return;
    for (const id of shownIdsOf(event, index)) shownIds.add(id);
  });

  events.forEach((event, index) => {
    if (!isRecordedType(event.type) || event.type === "reconstruction.shown") return;
    const atMs = insideWindow(event, startMs, nowMs);
    if (atMs === null) return;
    // A decision that names no reconstruction cannot be paired with a showing;
    // counting it would be a numerator that can outrun its denominator.
    const id = decisionIdOf(event);
    if (id === null || !shownIds.has(id)) return;
    const current = latest.get(id);
    if (current === undefined || atMs > current.atMs || (atMs === current.atMs && index > current.order)) {
      latest.set(id, {
        atMs,
        order: index,
        type: event.type,
        diffSize: event.type === "reconstruction.edited" ? diffSizeOf(event) : null,
      });
    }
  });

  let accepted = 0;
  let kept = 0;
  let edited = 0;
  let deleted = 0;
  let editSizeSum = 0;
  let editSizeCount = 0;
  for (const decision of latest.values()) {
    switch (decision.type) {
      case "reconstruction.accepted":
        accepted += 1;
        break;
      case "reconstruction.kept":
        kept += 1;
        break;
      case "reconstruction.edited":
        edited += 1;
        if (decision.diffSize !== null) {
          editSizeSum += decision.diffSize;
          editSizeCount += 1;
        }
        break;
      case "reconstruction.deleted":
        deleted += 1;
        break;
    }
  }

  const shown = shownIds.size;
  const lowSample = shown < LOW_SAMPLE_THRESHOLD;
  return {
    shown,
    accepted,
    kept,
    edited,
    deleted,
    accept_rate: rate(accepted, shown),
    keep_rate: rate(kept, shown),
    sample_size: shown,
    low_sample: lowSample,
    bias_note: lowSample ? `${LOW_SAMPLE_NOTE}。${BIAS_NOTE}` : BIAS_NOTE,
    mean_edit_size: editSizeCount === 0 ? null : editSizeSum / editSizeCount,
  };
}
