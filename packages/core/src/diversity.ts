import type { Hypothesis } from "./types.js";

/**
 * How far apart two variants are, and how far apart the set is as a whole.
 *
 * The metric is deliberately textual and offline: the card forbids an embedding
 * model, so the same input always produces the same number, in a test and on a
 * laptop with no network. A distance is `0` for two identical variants and `1`
 * for two variants that share nothing; `setDiversity` is the smallest pairwise
 * distance, because one collapsed pair is enough to make a three-variant set
 * useless. It is a near-duplicate detector: byte-level repeats and near-copy
 * restatements are refused, while a semantic paraphrase with replaced
 * vocabulary is out of scope (ADR 0060).
 */

/** Below this, the set is rejected before it can be shown to a person. */
export const DEFAULT_DIVERSITY_FLOOR = 0.25;

/** Below this, two variants are the same answer with a different label. */
export const DUPLICATE_DISTANCE = 0.05;

const STOP_WORDS = new Set([
  "a",
  "an",
  "and",
  "the",
  "for",
  "with",
  "into",
  "from",
  "that",
  "this",
  "are",
  "was",
  "its",
  "via",
  "our",
  "their",
  "use",
  "used",
  "using",
  "can",
  "will",
  "while",
  "then",
  "than",
  "not",
  "but",
  "all",
  "any",
  "one",
  "two",
]);

export type DiversityCode = "DIVERSITY_TOO_LOW" | "DUPLICATE_VARIANTS";

/**
 * What the metric is allowed to see. A hypothesis supplies `statement` and
 * `variant`; a replay candidate also supplies the structural fields, which are
 * compared when both sides provide them.
 */
export interface VariantText {
  statement: string;
  variant?: string;
  mechanism?: string;
  interface?: string;
  readout?: string;
}

const STRUCTURAL_FIELDS = ["mechanism", "interface", "readout"] as const;

export class DiversityError extends Error {
  readonly code: DiversityCode;
  readonly score: number;
  readonly floor: number;

  constructor(code: DiversityCode, message: string, score: number, floor: number) {
    super(message);
    this.name = "DiversityError";
    this.code = code;
    this.score = score;
    this.floor = floor;
  }
}

/** Lowercase alphanumeric tokens; a stop word carries no distinguishing content. */
export function variantTokens(text: string): Set<string> {
  const tokens = new Set<string>();
  for (const raw of text.toLowerCase().split(/[^a-z0-9]+/)) {
    if (raw.length < 3 || STOP_WORDS.has(raw)) continue;
    tokens.add(raw);
  }
  return tokens;
}

/**
 * How much of the smaller statement is repeated in the larger one. Jaccard
 * alone makes a near-copy that adds a few words look farther apart than it is
 * ("detect lead in soil" vs "for soil lead detection"), so the two are
 * averaged. This is a lexical restatement measure, not a semantic one.
 */
export function overlap(a: Set<string>, b: Set<string>): number {
  if (a.size === 0 && b.size === 0) return 1;
  if (a.size === 0 || b.size === 0) return 0;
  let shared = 0;
  for (const token of a) if (b.has(token)) shared += 1;
  return shared / Math.min(a.size, b.size);
}

export function jaccard(a: Set<string>, b: Set<string>): number {
  // Two empty statements are the same statement, not a maximally different
  // pair: treating them as disjoint would let "" score as fully diverse.
  if (a.size === 0 && b.size === 0) return 1;
  let shared = 0;
  for (const token of a) if (b.has(token)) shared += 1;
  return shared / (a.size + b.size - shared);
}

function normalise(value: string | undefined): string {
  return (value ?? "").trim().toLowerCase();
}

/**
 * `1 - similarity`, so identical variants are `0`. Similarity is the mean of
 * two terms: the content-token Jaccard overlap and, when both variants carry
 * structural fields, the share of the fields both sides carry that agree.
 * Structural fields are weighted `0.4` because a renamed mechanism with the same
 * sentence is still the same proposal; text is weighted `0.6` for the same
 * reason. The structural term counts only when both sides supply it, and it is
 * measured over the fields both sides carry: a pair without shared fields is
 * carried by its text alone rather than diluted by an absent term, and a pair
 * with one shared field that agrees is a duplicate instead of scoring one third
 * of the weight. This measures lexical/structural near-duplication; a semantic
 * paraphrase whose content vocabulary is replaced is out of scope (ADR 0060).
 */
export function variantDistance(a: VariantText, b: VariantText): number {
  const left = variantTokens(a.statement);
  const right = variantTokens(b.statement);
  let text = 0.5 * jaccard(left, right) + 0.5 * overlap(left, right);
  if (left.size === 0 && right.size === 0) {
    // A statement made only of short or stop words ("Use AI") tokenises to
    // nothing. Equal empty token sets must not turn two different statements
    // into duplicates, so compare the statements themselves; two terse
    // statements that are really equal still get distance `0` and remain
    // DUPLICATE_VARIANTS.
    text = normalise(a.statement) === normalise(b.statement) ? 1 : 0;
  }
  const shared = STRUCTURAL_FIELDS.filter(
    (field) => a[field] !== undefined && b[field] !== undefined,
  );
  if (shared.length === 0) return 1 - text;
  const structural =
    shared.filter((field) => normalise(a[field]) === normalise(b[field])).length /
    shared.length;
  return 1 - (0.6 * text + 0.4 * structural);
}

/**
 * The smallest pairwise distance. Fewer than two variants cannot collapse, so
 * the score is `1` (nothing to reject) rather than `NaN` or an error: a single
 * hypothesis is a different problem, not a diversity failure.
 */
export function setDiversity(variants: readonly VariantText[]): number {
  if (variants.length < 2) return 1;
  let minimum = 1;
  for (let i = 0; i < variants.length; i += 1) {
    for (let j = i + 1; j < variants.length; j += 1) {
      const left = variants[i]!;
      const right = variants[j]!;
      const distance = variantDistance(left, right);
      if (distance < minimum) minimum = distance;
    }
  }
  return minimum;
}

export interface DiversityReport {
  score: number;
  floor: number;
  pass: boolean;
}

/**
 * The floor, from `LATENT_DIVERSITY_FLOOR` when it is a sane number.
 * `0` is the deliberate off switch; every other value outside `[0, 1]`, or a
 * value that is not a number, keeps the default so a typo cannot disable the
 * gate.
 */
export function diversityFloor(env: NodeJS.ProcessEnv = process.env): number {
  const raw = env.LATENT_DIVERSITY_FLOOR;
  if (raw === undefined || raw.trim() === "") return DEFAULT_DIVERSITY_FLOOR;
  const value = Number(raw);
  if (!Number.isFinite(value) || value < 0 || value > 1) {
    // A typo in an environment variable must not silently disable the gate:
    // fall back to the default rather than to 0.
    return DEFAULT_DIVERSITY_FLOOR;
  }
  return value;
}

export function diversityReport(
  variants: readonly VariantText[],
  floor: number = diversityFloor(),
): DiversityReport {
  const score = setDiversity(variants);
  return { score, floor, pass: score >= floor };
}

/**
 * Reject a set that collapsed. Duplicates get their own code because "the model
 * returned the same sentence three times" and "the three answers are too alike"
 * are different defects and a caller should be able to tell them apart.
 */
export function assertDiversity(
  variants: readonly VariantText[],
  floor: number = diversityFloor(),
): DiversityReport {
  const report = diversityReport(variants, floor);
  if (variants.length >= 2 && report.score < DUPLICATE_DISTANCE) {
    throw new DiversityError(
      "DUPLICATE_VARIANTS",
      `variants are duplicates: smallest pairwise distance ${report.score.toFixed(3)} < ${DUPLICATE_DISTANCE}`,
      report.score,
      report.floor,
    );
  }
  if (!report.pass) {
    throw new DiversityError(
      "DIVERSITY_TOO_LOW",
      `variants are too alike: smallest pairwise distance ${report.score.toFixed(3)} < floor ${report.floor}`,
      report.score,
      report.floor,
    );
  }
  return report;
}

/** Hypotheses are what a brief is compiled from; this is the one adapter. */
export function hypothesisVariants(
  hypotheses: readonly Hypothesis[],
): VariantText[] {
  return hypotheses.map((hypothesis) => ({
    statement: hypothesis.statement,
    variant: hypothesis.variant,
  }));
}
