import { escapeMarkdownCell, wilsonInterval } from "@latent/core";
import type { CollisionHit, CollisionKind } from "./types.js";

/**
 * Collision metrics v1 (#193): does the collision engine actually find the
 * collisions we know about?
 *
 * The input is two halves that must stay apart:
 *
 * - `labels` are ground truth, authored against the replay prior art. A pair is
 *   `collision` when the prior carries the candidate's mechanism or interface,
 *   and `distinct` when it does not.
 * - `reports` are what the engine said about each candidate. A candidate with
 *   no report, and a prior the adapter skipped (`unchecked_priors`), were never
 *   examined. They are counted in `unchecked_share` and kept out of the checked
 *   denominator: "not examined" is not "examined and found distinct".
 *
 * A false negative is a labelled collision the engine missed; a false positive
 * is a labelled distinct pair the engine hit. Both carry the prior-art evidence
 * so a reader can check the label rather than trust the number.
 */

export type CollisionLabelValue = "collision" | "distinct";

export interface CollisionLabel {
  /** Replay case the pair comes from; the traceability key. */
  case: string;
  candidate: string;
  prior_id: string;
  label: CollisionLabelValue;
  kind: CollisionKind;
  /** Where the prior record lives, e.g. the prior-art URL or a fixture pointer. */
  evidence: string;
}

export interface LabelledCollisions {
  version: number;
  labels: CollisionLabel[];
}

/** The engine's answer for one candidate. */
export interface CandidateCollisionReport {
  candidate: string;
  /** `collisionReport(candidate, graph).hits`. */
  hits: readonly CollisionHit[];
  /** Priors this run never examined; they cannot count as checked negatives. */
  unchecked_priors?: readonly string[];
}

export interface MisclassifiedCollision {
  candidate: string;
  prior_id: string;
  expected: CollisionLabelValue;
  actual: CollisionLabelValue;
  kind: CollisionKind;
  /** The prior-art evidence for the pair, or the offending hit's evidence. */
  evidence: string;
}

export interface CollisionMetrics {
  /** Labelled pairs in the input. */
  labelled: number;
  /** Pairs the engine examined: the denominator of both rates. */
  n: number;
  recall: number | null;
  false_positive_rate: number | null;
  /** Wilson 95 % intervals over the checked pairs. */
  ci: { recall: [number, number] | null; fpr: [number, number] | null };
  /** Unchecked pairs over all labelled pairs. */
  unchecked_share: number;
  misclassified: MisclassifiedCollision[];
}

/** The replay-case facts a label must be traceable to. */
export interface CollisionLabelCase {
  prior_ids: readonly string[];
  candidates: readonly string[];
}

const LABEL_VALUES: readonly CollisionLabelValue[] = ["collision", "distinct"];
const KINDS: readonly CollisionKind[] = ["mechanism", "interface", "sequence"];

function round(value: number, places = 3): number {
  const factor = 10 ** places;
  return Math.round(value * factor) / factor;
}

function pairKey(candidate: string, priorId: string): string {
  return `${candidate}\u0000${priorId}`;
}

interface ObservedReport {
  matched: Set<string>;
  unchecked: Set<string>;
  hits: Map<string, CollisionHit>;
}

function indexReports(
  reports: readonly CandidateCollisionReport[],
): Map<string, ObservedReport> {
  const byCandidate = new Map<string, ObservedReport>();
  for (const report of reports) {
    if (byCandidate.has(report.candidate)) {
      throw new Error(`duplicate collision report for ${report.candidate}`);
    }
    const observed: ObservedReport = {
      matched: new Set(),
      unchecked: new Set(report.unchecked_priors ?? []),
      hits: new Map(),
    };
    for (const hit of report.hits) {
      // Any matched hit is the engine claiming the prior carries the candidate;
      // the report's `kind` is an axis, not a second verdict, so it is not part
      // of the comparison.
      if (hit.matched) observed.matched.add(hit.prior_id);
      if (!observed.hits.has(hit.prior_id)) observed.hits.set(hit.prior_id, hit);
    }
    byCandidate.set(report.candidate, observed);
  }
  return byCandidate;
}

function evidenceOf(
  observed: ObservedReport | undefined,
  priorId: string,
  fallback: string,
): string {
  const hit = observed?.hits.get(priorId);
  return hit?.evidence.span ?? hit?.evidence.snapshot_hash ?? fallback;
}

export function collisionMetrics(
  labels: readonly CollisionLabel[],
  reports: readonly CandidateCollisionReport[],
): CollisionMetrics {
  const byCandidate = indexReports(reports);
  const seen = new Set<string>();

  let checked = 0;
  let truePositives = 0;
  let falseNegatives = 0;
  let falsePositives = 0;
  let trueNegatives = 0;
  const misclassified: MisclassifiedCollision[] = [];

  for (const label of labels) {
    const key = pairKey(label.candidate, label.prior_id);
    if (seen.has(key)) {
      throw new Error(
        `duplicate label for ${label.candidate}/${label.prior_id}`,
      );
    }
    seen.add(key);

    const observed = byCandidate.get(label.candidate);
    if (observed === undefined || observed.unchecked.has(label.prior_id)) {
      // Never examined: not a miss, and not a checked negative either.
      continue;
    }

    checked += 1;
    const actual: CollisionLabelValue = observed.matched.has(label.prior_id)
      ? "collision"
      : "distinct";
    const expected = label.label;

    if (expected === "collision" && actual === "collision") truePositives += 1;
    else if (expected === "collision" && actual === "distinct") falseNegatives += 1;
    else if (expected === "distinct" && actual === "collision") falsePositives += 1;
    else trueNegatives += 1;

    if (expected !== actual) {
      misclassified.push({
        candidate: label.candidate,
        prior_id: label.prior_id,
        expected,
        actual,
        kind: label.kind,
        // A false positive points at the hit that fired; a false negative
        // points at the prior record the engine failed to find.
        evidence:
          actual === "collision"
            ? evidenceOf(observed, label.prior_id, label.evidence)
            : label.evidence,
      });
    }
  }

  const positives = truePositives + falseNegatives;
  const negatives = falsePositives + trueNegatives;
  const labelled = labels.length;

  return {
    labelled,
    n: checked,
    recall: positives === 0 ? null : round(truePositives / positives),
    false_positive_rate:
      negatives === 0 ? null : round(falsePositives / negatives),
    ci: {
      recall: positives === 0 ? null : wilsonInterval(truePositives, positives),
      fpr: negatives === 0 ? null : wilsonInterval(falsePositives, negatives),
    },
    unchecked_share: labelled === 0 ? 0 : round((labelled - checked) / labelled),
    misclassified,
  };
}

/**
 * Check a label file against the replay cases it claims to describe. A label
 * that names a case or a prior that does not exist is a fabricated citation,
 * not a measurement, so the caller refuses the whole file.
 */
export function checkCollisionLabels(
  document: LabelledCollisions,
  cases: ReadonlyMap<string, CollisionLabelCase>,
): string[] {
  const issues: string[] = [];
  if (document.version !== 1) {
    issues.push(`version must be 1, got ${String(document.version)}`);
  }
  if (!Array.isArray(document.labels) || document.labels.length < 30) {
    issues.push(
      `at least 30 labels are required, got ${Array.isArray(document.labels) ? document.labels.length : 0}`,
    );
  }
  const seen = new Set<string>();
  for (const [index, entry] of (document.labels ?? []).entries()) {
    const where = `labels[${index}]`;
    const known = cases.get(entry.case);
    if (known === undefined) {
      issues.push(`${where}: unknown replay case ${String(entry.case)}`);
      continue;
    }
    if (!known.candidates.includes(entry.candidate)) {
      issues.push(
        `${where}: candidate ${String(entry.candidate)} is not in ${entry.case}`,
      );
    }
    if (!known.prior_ids.includes(entry.prior_id)) {
      issues.push(
        `${where}: prior ${String(entry.prior_id)} is not in ${entry.case}`,
      );
    }
    if (!LABEL_VALUES.includes(entry.label)) {
      issues.push(`${where}: label must be collision or distinct`);
    }
    if (!KINDS.includes(entry.kind)) {
      issues.push(`${where}: kind must be mechanism, interface or sequence`);
    }
    if (typeof entry.evidence !== "string" || entry.evidence.trim() === "") {
      issues.push(`${where}: evidence must be a non-empty pointer`);
    }
    const key = `${entry.case}\u0000${pairKey(entry.candidate, entry.prior_id)}`;
    if (seen.has(key)) {
      issues.push(`${where}: duplicate pair ${entry.candidate}/${entry.prior_id}`);
    }
    seen.add(key);
  }
  return issues;
}

function percent(value: number | null): string {
  return value === null ? "n/a" : `${(value * 100).toFixed(1)}%`;
}

function interval(ci: [number, number] | null): string {
  return ci === null ? "n/a" : `[${ci[0].toFixed(3)}, ${ci[1].toFixed(3)}]`;
}

/** `latent eval collisions --format md`: the baseline as a document. */
export function renderCollisionMetricsMarkdown(
  metrics: CollisionMetrics,
): string {
  const rows =
    metrics.misclassified.length > 0
      ? metrics.misclassified
          .map(
            (entry) =>
              `| ${escapeMarkdownCell(entry.candidate)} | ${escapeMarkdownCell(entry.prior_id)} | ${entry.kind} | ${entry.expected} | ${entry.actual} | ${escapeMarkdownCell(entry.evidence)} |`,
          )
          .join("\n")
      : "| — | — | — | — | — | — |";
  return [
    "## Collision metrics",
    "",
    `Labelled pairs: **${metrics.labelled}**, checked: **${metrics.n}**, unchecked: **${percent(metrics.unchecked_share)}**`,
    "",
    `Recall: **${percent(metrics.recall)}** ${interval(metrics.ci.recall)} (Wilson 95 %)`,
    "",
    `False-positive rate: **${percent(metrics.false_positive_rate)}** ${interval(metrics.ci.fpr)} (Wilson 95 %)`,
    "",
    "| Candidate | Prior | Kind | Expected | Actual | Evidence |",
    "|---|---|---|---|---|---|",
    rows,
    "",
  ].join("\n");
}
