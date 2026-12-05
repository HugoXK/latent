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

/**
 * Counts the five reconstruction events inside the window and derives the rates.
 *
 * An event with an unparseable `at` is skipped rather than counted at time zero:
 * a bad row must not widen the denominator.
 */
export function reconstructionMetrics(
  events: readonly RecordedEvent[],
  window: ReconstructionWindow,
): ReconstructionMetrics {
  const now = window.now ?? new Date();
  const startMs = now.getTime() - window.windowDays * DAY_MS;

  let shown = 0;
  let accepted = 0;
  let kept = 0;
  let edited = 0;
  let deleted = 0;
  let editSizeSum = 0;
  let editSizeCount = 0;

  for (const event of events) {
    if (!isRecordedType(event.type)) continue;
    const atMs = Date.parse(event.at);
    if (!Number.isFinite(atMs) || atMs < startMs || atMs > now.getTime()) continue;
    switch (event.type) {
      case "reconstruction.shown":
        shown += 1;
        break;
      case "reconstruction.accepted":
        accepted += 1;
        break;
      case "reconstruction.kept":
        kept += 1;
        break;
      case "reconstruction.edited": {
        edited += 1;
        const size = diffSizeOf(event);
        if (size !== null) {
          editSizeSum += size;
          editSizeCount += 1;
        }
        break;
      }
      case "reconstruction.deleted":
        deleted += 1;
        break;
    }
  }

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
