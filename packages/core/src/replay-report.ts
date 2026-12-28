/**
 * `#192a`: the expert-panel report.
 *
 * A pass rate is the number the card quotes and the number a reader is most
 * likely to over-trust, so it is never printed alone: every rate comes with the
 * Wilson 95% interval for the same counts, and every disagreement keeps both
 * sides (`expected`/`actual`) instead of collapsing into "failed".
 *
 * Nothing here re-judges a case. The suite runner decides pass/fail; this module
 * only counts what it decided, which is the card's stated non-goal.
 */

import { wilsonInterval } from "./calibration.js";

/** A named reason a case did not agree, as the suite runner reports it. */
export interface ReportMiss {
  readonly case_id: string;
  readonly axis: string;
  readonly expected: string;
  readonly actual: string;
}

export interface ReportGate {
  readonly available: boolean;
  readonly agreement: number | null;
  readonly compared: number;
}

export interface ReportCollision {
  readonly available: boolean;
  readonly precision: number | null;
  readonly recall: number | null;
}

export interface ReportCase {
  readonly case_id: string;
  readonly passed: boolean;
  readonly misses: readonly ReportMiss[];
  /** The replay runner's gate axis; absent when the caller did not run one. */
  readonly gate?: ReportGate;
  /** Collision is reported beside `passed`, never as a pass/fail rule. */
  readonly collision?: ReportCollision;
  /** Demo cases are counted, then reported separately so the rate can be discounted. */
  readonly illustrative?: boolean;
}

/** The suite report `latent eval replay --cases` already writes. */
export interface SuiteReportInput {
  readonly suite: string;
  readonly cases: readonly ReportCase[];
}

/** Named apart from `Interval` in `packages/novelty`, which is a tuple type. */
export interface WilsonInterval {
  readonly point: number;
  readonly low: number;
  readonly high: number;
}

export interface Disagreement {
  readonly case_id: string;
  readonly misses: readonly ReportMiss[];
}

export interface SuiteGateSummary {
  readonly available_cases: number;
  readonly compared_cases: number;
  readonly compared: number;
  readonly mean_agreement: number | null;
}

export interface SuiteCollisionPopulation {
  readonly cases: number;
  readonly available_cases: number;
  readonly mean_precision: number | null;
  readonly mean_recall: number | null;
}

export interface SuiteCollisionSummary extends SuiteCollisionPopulation {
  readonly illustrative: SuiteCollisionPopulation;
  readonly registry: SuiteCollisionPopulation;
}

export interface SuiteSummary {
  readonly suite: string;
  readonly cases: number;
  /** `passed / cases`, rounded to four places; `0` when there are no cases. */
  readonly agreement: number;
  readonly wilson: WilsonInterval;
  readonly disagreements: readonly Disagreement[];
  /** How many of `cases` were illustrative, so the rate can be read with that in mind. */
  readonly illustrative: number;
  /** The gate axis, counted separately from the case pass rate. */
  readonly gate: SuiteGateSummary;
  /** Collision availability and scores, split by the two fixture populations. */
  readonly collision: SuiteCollisionSummary;
}

function round4(value: number): number {
  return Math.round(value * 10_000) / 10_000;
}

/**
 * The same Wilson interval `calibration.ts` uses, with the point estimate beside
 * it and one difference: an empty suite is "no information", so the bounds are
 * `[0, 1]` rather than the `[0, 1]` of a zero-count interval that reads as a
 * measurement. Reusing the calibration function keeps one formula in the tree;
 * a second copy is how two reports start disagreeing.
 */
export function suiteInterval(successes: number, total: number): WilsonInterval {
  if (!Number.isFinite(successes) || !Number.isFinite(total) || total <= 0) {
    return { point: 0, low: 0, high: 1 };
  }
  const [low, high] = wilsonInterval(successes, total);
  return {
    point: round4(Math.min(1, Math.max(0, successes / total))),
    low,
    high,
  };
}

function meanOf(values: readonly (number | null | undefined)[]): number | null {
  const numbers = values.filter((value): value is number => typeof value === "number");
  return numbers.length === 0
    ? null
    : round4(numbers.reduce((total, value) => total + value, 0) / numbers.length);
}

function collisionPopulation(
  cases: readonly ReportCase[],
): SuiteCollisionPopulation {
  const available = cases.filter((entry) => entry.collision?.available === true);
  return {
    cases: cases.length,
    available_cases: available.length,
    mean_precision: meanOf(
      available.map((entry) => entry.collision?.precision),
    ),
    mean_recall: meanOf(available.map((entry) => entry.collision?.recall)),
  };
}

/**
 * Summarises a suite report as a rate with its interval and its disagreements.
 *
 * `agreement` counts a case as agreeing only when it has no named miss, which is
 * the same rule the runner uses for `passed`; deriving it from `misses` rather
 * than trusting a second field keeps one source of truth.
 */
export function summarizeReplaySuite(report: SuiteReportInput): SuiteSummary {
  const cases = report.cases;
  const passed = cases.filter((entry) => entry.misses.length === 0).length;
  const gateCases = cases.filter((entry) => entry.gate?.available === true);
  const agreements = gateCases
    .map((entry) => entry.gate?.agreement)
    .filter((value): value is number => value !== null && value !== undefined);
  const compared = gateCases.reduce(
    (total, entry) => total + (entry.gate?.compared ?? 0),
    0,
  );
  const illustrativeCases = cases.filter((entry) => entry.illustrative === true);
  const registryCases = cases.filter((entry) => entry.illustrative !== true);
  return {
    suite: report.suite,
    cases: cases.length,
    agreement: cases.length === 0 ? 0 : round4(passed / cases.length),
    wilson: suiteInterval(passed, cases.length),
    disagreements: cases
      .filter((entry) => entry.misses.length > 0)
      .map((entry) => ({ case_id: entry.case_id, misses: entry.misses })),
    illustrative: illustrativeCases.length,
    gate: {
      available_cases: gateCases.length,
      compared_cases: gateCases.filter((entry) => (entry.gate?.compared ?? 0) > 0).length,
      compared,
      mean_agreement: meanOf(agreements),
    },
    collision: {
      ...collisionPopulation(cases),
      illustrative: collisionPopulation(illustrativeCases),
      registry: collisionPopulation(registryCases),
    },
  };
}

/** Percent, because a report read by a person is not a JSON dump. */
function percent(value: number): string {
  return `${(value * 100).toFixed(1)}%`;
}

/** The collision axis, with illustrative and registry rates on separate lines. */
export function renderSuiteCollisionMarkdown(
  summary: SuiteCollisionSummary,
): string[] {
  if (summary.available_cases === 0) {
    return [`- collision: unavailable (0 of ${summary.cases} case(s))`];
  }
  const line = (label: string, value: SuiteCollisionPopulation): string =>
    value.available_cases === 0
      ? `- collision${label}: unavailable (0 of ${value.cases} case(s))`
      : `- collision${label}: ${value.available_cases} of ${value.cases} case(s) available; mean precision ${percent(value.mean_precision ?? 0)}, mean recall ${percent(value.mean_recall ?? 0)}`;
  return [
    line("", summary),
    line(" illustrative", summary.illustrative),
    line(" registry", summary.registry),
  ];
}

/**
 * The Markdown form. It leads with the interval, names the illustrative share when
 * there is one, and lists every disagreement with both sides — a report that says
 * only "agreement: 75%" invites a reader to treat four cases as a measurement.
 */
export function renderSuiteSummaryMarkdown(summary: SuiteSummary): string {
  const lines = [
    `# Replay agreement ${summary.suite}`,
    "",
    `- cases: ${summary.cases}`,
    `- agreement: ${percent(summary.agreement)} (95% CI ${percent(summary.wilson.low)}–${percent(summary.wilson.high)})`,
  ];
  if (summary.illustrative > 0) {
    lines.push(
      `- illustrative: ${summary.illustrative} of ${summary.cases} (demo cases, not evidence)`,
    );
  }
  lines.push(
    summary.gate.available_cases === 0
      ? `- gate: unavailable (0 of ${summary.cases} case(s))`
      : `- gate: ${percent(summary.gate.mean_agreement ?? 0)} mean agreement over ${summary.gate.compared} comparison(s), ${summary.gate.compared_cases} of ${summary.cases} case(s) compared`,
  );
  lines.push(...renderSuiteCollisionMarkdown(summary.collision));
  lines.push("", "## Disagreements");
  if (summary.disagreements.length === 0) {
    lines.push("", `No disagreement: all ${summary.cases} case(s) agreed.`);
    return `${lines.join("\n")}\n`;
  }
  for (const disagreement of summary.disagreements) {
    lines.push("", `### ${disagreement.case_id}`);
    for (const miss of disagreement.misses) {
      lines.push(`- ${miss.axis}: expected ${miss.expected}, got ${miss.actual}`);
    }
  }
  return `${lines.join("\n")}\n`;
}
