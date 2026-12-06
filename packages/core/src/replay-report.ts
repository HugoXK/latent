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

export interface ReportCase {
  readonly case_id: string;
  readonly passed: boolean;
  readonly misses: readonly ReportMiss[];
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

export interface SuiteSummary {
  readonly suite: string;
  readonly cases: number;
  /** `passed / cases`, rounded to four places; `0` when there are no cases. */
  readonly agreement: number;
  readonly wilson: WilsonInterval;
  readonly disagreements: readonly Disagreement[];
  /** How many of `cases` were illustrative, so the rate can be read with that in mind. */
  readonly illustrative: number;
}

function round4(value: number): number {
  return Math.round(value * 10_000) / 10_000;
}

function clamp01(value: number): number {
  return Math.min(1, Math.max(0, value));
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
  return {
    suite: report.suite,
    cases: cases.length,
    agreement: cases.length === 0 ? 0 : round4(passed / cases.length),
    wilson: suiteInterval(passed, cases.length),
    disagreements: cases
      .filter((entry) => entry.misses.length > 0)
      .map((entry) => ({ case_id: entry.case_id, misses: entry.misses })),
    illustrative: cases.filter((entry) => entry.illustrative === true).length,
  };
}

/** Percent, because a report read by a person is not a JSON dump. */
function percent(value: number): string {
  return `${(value * 100).toFixed(1)}%`;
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
