/**
 * Calibration v2 (#196): does the confidence we publish match what happened?
 *
 * The input is a flat list of `(prediction, outcome)` records, one per recorded
 * decision. Three conventions the caller cannot get wrong by accident:
 *
 * - **Dedup.** `outcomes` is append-only, so a corrected idea contributes more
 *   than one row. Calibration scores the *first* decision: the confidence the
 *   brief published is the thing being calibrated, and a later correction moves
 *   the idea, not the forecast. Ties on `decided_at` keep the earlier input
 *   entry, so the caller's order is the tie-break and the result is stable.
 * - **Backdating.** A decision cannot precede its prediction, so a record whose
 *   `decided_at` is before `predicted_at` is counted in `excluded_backdated`
 *   and kept out of the denominator. A `decided_at` that is missing or
 *   unparseable, and a `predicted_at` that is present but unparseable, are
 *   excluded the same way: guessing a date would put a hand-entered record into
 *   the curve silently. A record with *no* `predicted_at` is counted, because
 *   there is nothing to check the decision against — the guard needs a
 *   prediction time, and its absence is not evidence of backdating.
 * - **Intervals.** Every bin carries a Wilson 95 % interval, which stays inside
 *   `[0, 1]` at small n where a normal approximation does not. Under five
 *   samples the bin is flagged `low_sample`; the interval is still reported,
 *   because hiding it is worse than showing its width.
 */

const Z_95 = 1.96;
const DEFAULT_BINS = 5;
const LOW_SAMPLE = 5;

export interface CalibrationRecord {
  /** The idea the prediction was about. */
  idea_id: string;
  /**
   * The answered variable the confidence belongs to. One idea contributes one
   * record per answered variable, so dedupe keys on `(idea_id, variable)`; an
   * idea-level record leaves it undefined and dedupes by idea alone.
   */
  variable?: string;
  /** The confidence the brief published, in `[0, 1]`. */
  confidence: number;
  /** Whether the decision was realised. */
  success: boolean;
  /** When the outcome was recorded. */
  decided_at?: string | null;
  /** When the prediction was made. */
  predicted_at?: string | null;
}

export interface CalibrationPair {
  /** The prediction that was recorded; its id is the calibration key. */
  prediction: { id: string; confidence: number };
  /** The outcome that was paired with that prediction. */
  outcome: { id: string; value: boolean };
  /** When the pair was recorded; this becomes the record's `decided_at`. */
  recorded_at: string;
}

export interface CalibrationBin {
  /** Mean predicted confidence of the records in this bin. */
  confidence: number;
  /** Observed success rate, `successes / n`. */
  observed: number;
  n: number;
  /** Wilson 95 % interval over `observed`. */
  ci: [number, number];
  /** Fewer than five records: the interval is reported, never extrapolated. */
  low_sample: boolean;
}

export interface CalibrationReport {
  /** Observations that count: one per calibration key, duplicates collapsed, backdated excluded. */
  n: number;
  /** Records dropped because a timestamp was missing, unparseable or backdated. */
  excluded_backdated: number;
  /** Records an adapter dropped: no realised outcome, or no constraint state. */
  excluded_unlabelled: number;
  /** Brier score over the counted records, three decimals. */
  brier: number;
  bins: CalibrationBin[];
}

export class CalibrationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "CalibrationError";
  }
}

function round(value: number, places = 3): number {
  const factor = 10 ** places;
  return Math.round(value * factor) / factor;
}

/**
 * Wilson score interval for `successes` out of `n` at 95 %.
 *
 * Unlike `p ± z·sqrt(p(1-p)/n)`, the bounds stay inside `[0, 1]` for small `n`
 * and for `p` at 0 or 1, which is where a reliability diagram with five bins
 * actually lives.
 */
export function wilsonInterval(successes: number, n: number): [number, number] {
  if (n <= 0) return [0, 1];
  const p = successes / n;
  const z2 = Z_95 * Z_95;
  const denominator = 1 + z2 / n;
  const centre = (p + z2 / (2 * n)) / denominator;
  const spread =
    (Z_95 * Math.sqrt((p * (1 - p)) / n + z2 / (4 * n * n))) / denominator;
  const low = Math.max(0, centre - spread);
  const high = Math.min(1, centre + spread);
  return [round(low), round(high)];
}

function dateValue(value: string | null | undefined): number | null {
  if (value === null || value === undefined || value === "") return null;
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) ? parsed : null;
}

/**
 * Collapse repeated outcomes to one record per idea and drop backdated ones.
 * The returned order is stable: sorted by `idea_id`, so bins and the Brier score
 * do not depend on the caller's iteration order.
 */
function recordKey(record: CalibrationRecord): string {
  return `${record.idea_id}\u0000${record.variable ?? ""}`;
}

function counted(records: readonly CalibrationRecord[]): {
  kept: CalibrationRecord[];
  excluded_backdated: number;
} {
  let excluded = 0;
  const firstDecision = new Map<string, CalibrationRecord>();
  for (const record of records) {
    if (!Number.isFinite(record.confidence) || record.confidence < 0 || record.confidence > 1) {
      throw new CalibrationError(
        `confidence must be a number in [0, 1], received ${String(record.confidence)} for idea ${record.idea_id}`,
      );
    }
    const decidedAt = dateValue(record.decided_at);
    const predictedAt = dateValue(record.predicted_at);
    if (decidedAt === null || (record.predicted_at != null && predictedAt === null)) {
      excluded += 1;
      continue;
    }
    if (predictedAt !== null && decidedAt < predictedAt) {
      excluded += 1;
      continue;
    }
    const key = recordKey(record);
    const existing = firstDecision.get(key);
    if (!existing) {
      firstDecision.set(key, record);
      continue;
    }
    const existingAt = dateValue(existing.decided_at) ?? Number.POSITIVE_INFINITY;
    if (decidedAt < existingAt) firstDecision.set(key, record);
  }
  const kept = [...firstDecision.values()].sort((a, b) =>
    recordKey(a).localeCompare(recordKey(b)),
  );
  return { kept, excluded_backdated: excluded };
}

/**
 * Reliability bins over the counted records. Empty bins are omitted: a bin with
 * no prediction is not evidence of anything and would flatten the diagram.
 */
export function reliabilityBins(
  records: readonly CalibrationRecord[],
  binCount = DEFAULT_BINS,
): CalibrationBin[] {
  if (!Number.isInteger(binCount) || binCount < 1) {
    throw new CalibrationError(`bins must be a positive integer, received ${String(binCount)}`);
  }
  const buckets = new Map<number, CalibrationRecord[]>();
  for (const record of records) {
    const index = Math.min(Math.floor(record.confidence * binCount), binCount - 1);
    const bucket = buckets.get(index);
    if (bucket) bucket.push(record);
    else buckets.set(index, [record]);
  }
  return [...buckets.entries()]
    .sort(([left], [right]) => left - right)
    .map(([, bucket]) => {
      const successes = bucket.filter((record) => record.success).length;
      const confidence =
        bucket.reduce((sum, record) => sum + record.confidence, 0) / bucket.length;
      return {
        confidence: round(confidence),
        observed: round(successes / bucket.length),
        n: bucket.length,
        ci: wilsonInterval(successes, bucket.length),
        low_sample: bucket.length < LOW_SAMPLE,
      };
    });
}

/**
 * The report the `latent eval calibration` command prints.
 *
 * `brier` is the mean squared error of the published confidence against the
 * realised outcome; a perfectly calibrated set cannot reach 0 unless every
 * prediction is 0 or 1 and right, which is the point of the number.
 */
export function calibration(
  records: readonly CalibrationRecord[],
  options: { bins?: number } = {},
): CalibrationReport {
  const { kept, excluded_backdated } = counted(records);
  const brier =
    kept.length === 0
      ? 0
      : round(
          kept.reduce(
            (sum, record) =>
              sum + (record.confidence - (record.success ? 1 : 0)) ** 2,
            0,
          ) / kept.length,
        );
  return {
    n: kept.length,
    excluded_backdated,
    excluded_unlabelled: 0,
    brier,
    bins: reliabilityBins(kept, options.bins ?? DEFAULT_BINS),
  };
}

/**
 * Turn stored `(prediction, outcome)` pairs into the same report. The
 * `Calibrator` port carries no separate idea id or answered variable, so the
 * prediction id is the key; each pair contributes at most one observation and
 * the no-variable dedupe rule from `calibration` applies.
 */
export function calibrationFromPairs(
  pairs: readonly CalibrationPair[],
  options: { bins?: number } = {},
): CalibrationReport {
  return calibration(
    pairs.map((pair) => ({
      idea_id: pair.prediction.id,
      confidence: pair.prediction.confidence,
      success: pair.outcome.value,
      decided_at: pair.recorded_at,
    })),
    options,
  );
}

/**
 * Expand persisted outcomes into calibration records.
 *
 * The confidence a project actually committed to lives on the answered
 * constraint variable (`ConstraintVariable.confidence`), not on the outcome row:
 * `outcome.schema.json` has no confidence field, and adding one would be a
 * schema change the card rules out. So one idea with a realised outcome and `k`
 * answered variables contributes `k` records — the same expansion
 * `observationsFromOutcomes` performs, which is why AC5's counts agree.
 *
 * Dedupe happens on the outcome side first: the first decision per idea wins, so
 * three outcomes for one idea still contribute one record per variable.
 */
export function calibrationFromOutcomes(
  outcomes: readonly {
    idea_id: string;
    realised_success?: boolean;
    decided_at?: string | null;
  }[],
  states: ReadonlyMap<
    string,
    {
      variables: Record<string, { confidence: number; updated_at?: string | null }>;
      updated_at?: string | null;
    }
  >,
  options: { bins?: number } = {},
): CalibrationReport {
  const firstOutcome = new Map<string, (typeof outcomes)[number]>();
  for (const outcome of outcomes) {
    const existing = firstOutcome.get(outcome.idea_id);
    if (!existing) {
      firstOutcome.set(outcome.idea_id, outcome);
      continue;
    }
    const existingAt = dateValue(existing.decided_at) ?? Number.POSITIVE_INFINITY;
    const nextAt = dateValue(outcome.decided_at) ?? Number.POSITIVE_INFINITY;
    if (nextAt < existingAt) firstOutcome.set(outcome.idea_id, outcome);
  }

  const records: CalibrationRecord[] = [];
  let skipped = 0;
  for (const [ideaId, outcome] of [...firstOutcome.entries()].sort(([a], [b]) =>
    a.localeCompare(b),
  )) {
    const state = states.get(ideaId);
    if (!state) {
      skipped += 1;
      continue;
    }
    // An outcome without `realised_success` is not a labelled example: counting
    // it as a failure would make every unresolved idea look mis-calibrated.
    if (typeof outcome.realised_success !== "boolean") {
      skipped += 1;
      continue;
    }
    for (const [variable, value] of Object.entries(state.variables)) {
      records.push({
        idea_id: ideaId,
        variable,
        confidence: value.confidence,
        success: outcome.realised_success,
        decided_at: outcome.decided_at ?? null,
        predicted_at: value.updated_at ?? state.updated_at ?? null,
      });
    }
  }
  const report = calibration(records, options);
  return { ...report, excluded_unlabelled: report.excluded_unlabelled + skipped };
}
