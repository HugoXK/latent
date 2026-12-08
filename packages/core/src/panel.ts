/**
 * `#574`: the expert-panel kit.
 *
 * `docs/eval/expert-panel.md` defines the run record, the card, the score sheet
 * and the agreement rule. This module is the mechanical half: it builds
 * de-identified cards from replay cases and turns a score sheet into agreement
 * with a Wilson interval and an explicit disagreement list.
 *
 * It deliberately does not judge a case. Agreement is two humans' binary
 * decisions; the suite runner's `passed/cases` is a different number and stays in
 * `replay-report.ts`.
 */

import { wilsonInterval } from "./calibration.js";
import type { ReplayCase } from "./replay.js";

export interface PanelCard {
  readonly case_id: string;
  readonly statement: string;
  /** Constraint values only: no variable provenance, confidence or names. */
  readonly constraints: readonly unknown[];
  readonly candidates: readonly string[];
}

export interface PanelRunCase {
  readonly case_id: string;
  /** 1-based presented order, written before the first card is shown. */
  readonly order: number;
}

export interface PanelExclusion {
  readonly case_id: string;
  readonly reason: "illustrative";
}

export interface PanelRunRecord {
  readonly run_id: string;
  readonly seed: number;
  readonly suite: string;
  readonly generated_at: string;
  readonly cases: readonly PanelRunCase[];
  readonly excluded: readonly PanelExclusion[];
}

export interface PanelExport {
  readonly run: PanelRunRecord;
  readonly cards: readonly PanelCard[];
}

export interface PanelExportOptions {
  readonly runId: string;
  readonly seed: number;
  readonly suite: string;
  /** Injected so a test can pin the record; defaults to the wall clock. */
  readonly now?: string;
}

export type PanelDecision = "advance" | "stop";
export type PanelLevel = 1 | 2 | 3 | 4 | 5;

export interface PanelScoreLine {
  readonly run_id: string;
  readonly case_id: string;
  readonly reviewer: string;
  readonly level: PanelLevel;
  readonly decision: PanelDecision;
  readonly rationale: string;
  readonly coi: string;
  readonly scored_at: string;
  readonly role?: "third";
}

export interface PanelFirstPass {
  readonly reviewer: string;
  readonly level: PanelLevel;
  readonly decision: PanelDecision;
  readonly rationale: string;
}

/**
 * Why a disagreement is still open. The two cases are different facts and must
 * never collapse into one record: `never_arbitrated` means no third reviewer
 * scored the case yet, `third_disagreed` means all three reviews differ and the
 * protocol already spent its arbitration step.
 */
export type PanelUnresolvedReason = "never_arbitrated" | "third_disagreed";

export interface PanelDisagreement {
  readonly case_id: string;
  readonly first: readonly PanelFirstPass[];
  readonly third?: PanelFirstPass;
  /** `stop` when unresolved: §4.3 says an unresolved case does not advance. */
  readonly final: PanelDecision;
  readonly resolved_by: "third_reviewer" | null;
  readonly unresolved_reason: PanelUnresolvedReason | null;
  /** The question the panel could not settle, so the next round can narrow it. */
  readonly open_question: string | null;
}

export interface PanelSummary {
  readonly run_id: string;
  readonly cases: number;
  readonly scored: number;
  readonly agreement: number;
  readonly wilson: { readonly point: number; readonly low: number; readonly high: number };
  readonly disagreements: readonly PanelDisagreement[];
  readonly unscored: readonly string[];
  readonly arbitrated: number;
  readonly unresolved: number;
  readonly reviewers: readonly string[];
}

/** A score-sheet problem a report must refuse rather than average away. */
export class PanelScoreError extends Error {
  readonly code: string;
  constructor(code: string, message: string) {
    super(message);
    this.name = "PanelScoreError";
    this.code = code;
  }
}

/** Mulberry32: small, deterministic, and not a cryptographic claim. */
function mulberry32(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function shuffled<T>(items: readonly T[], random: () => number): T[] {
  const out = [...items];
  for (let i = out.length - 1; i > 0; i -= 1) {
    const j = Math.floor(random() * (i + 1));
    const value = out[i] as T;
    out[i] = out[j] as T;
    out[j] = value;
  }
  return out;
}

function constraintValues(replay: ReplayCase): unknown[] {
  return Object.values(replay.constraints.variables)
    .map((entry) => entry.value)
    .sort((left, right) => String(left).localeCompare(String(right)));
}

/**
 * Builds the run record and the cards. Illustrative cases are excluded before
 * the shuffle, so a demo can never enter the denominator; the exclusion is
 * recorded instead of being silent.
 */
export function buildPanelExport(
  cases: readonly ReplayCase[],
  options: PanelExportOptions,
): PanelExport {
  const excluded: PanelExclusion[] = [];
  const eligible: ReplayCase[] = [];
  for (const replay of cases) {
    if (replay.metadata.illustrative) {
      excluded.push({ case_id: replay.metadata.id, reason: "illustrative" });
    } else {
      eligible.push(replay);
    }
  }

  const random = mulberry32(options.seed);
  const ordered = shuffled(eligible, random);
  const runCases = ordered.map((replay, index) => ({
    case_id: replay.metadata.id,
    order: index + 1,
  }));
  const cards = ordered.map((replay) => ({
    case_id: replay.metadata.id,
    statement: replay.fragment.content.trim(),
    constraints: constraintValues(replay),
    candidates: shuffled(
      replay.expected_candidates.map((candidate) => candidate.statement),
      random,
    ),
  }));

  return {
    run: {
      run_id: options.runId,
      seed: options.seed,
      suite: options.suite,
      generated_at: options.now ?? new Date().toISOString(),
      cases: runCases,
      excluded,
    },
    cards,
  };
}

function requireString(value: unknown, code: string, field: string): string {
  if (typeof value !== "string" || value.trim() === "") {
    throw new PanelScoreError(code, `a score line needs a non-empty ${field}`);
  }
  return value;
}

function isLevel(value: unknown): value is PanelLevel {
  return value === 1 || value === 2 || value === 3 || value === 4 || value === 5;
}

/**
 * Validates one line against §5. The obligations are the protocol's: a decision
 * follows from the level, and the levels that need a sentence are 1, 2, 4 and 5.
 */
export function parsePanelScoreLine(value: unknown, run: PanelRunRecord): PanelScoreLine {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw new PanelScoreError("PANEL_LINE_INVALID", "a score line must be a JSON object");
  }
  const record = value as Record<string, unknown>;
  const runId = requireString(record.run_id, "PANEL_RUN_MISMATCH", "run_id");
  if (runId !== run.run_id) {
    throw new PanelScoreError(
      "PANEL_RUN_MISMATCH",
      `score line names run ${JSON.stringify(runId)}, expected ${JSON.stringify(run.run_id)}`,
    );
  }
  const caseId = requireString(record.case_id, "PANEL_CASE_UNKNOWN", "case_id");
  if (!run.cases.some((entry) => entry.case_id === caseId)) {
    throw new PanelScoreError(
      "PANEL_CASE_UNKNOWN",
      `case ${JSON.stringify(caseId)} is not in run ${run.run_id}`,
    );
  }
  const reviewer = requireString(record.reviewer, "PANEL_REVIEWER_REQUIRED", "reviewer");
  if (!isLevel(record.level)) {
    throw new PanelScoreError("PANEL_LEVEL_INVALID", "level must be an integer from 1 to 5");
  }
  const decision = record.decision;
  if (decision !== "advance" && decision !== "stop") {
    throw new PanelScoreError("PANEL_DECISION_INVALID", 'decision must be "advance" or "stop"');
  }
  const expected = record.level >= 3 ? "advance" : "stop";
  if (decision !== expected) {
    throw new PanelScoreError(
      "PANEL_DECISION_MISMATCH",
      `level ${record.level} requires decision ${JSON.stringify(expected)}, got ${JSON.stringify(decision)}`,
    );
  }
  const rationale = typeof record.rationale === "string" ? record.rationale.trim() : "";
  if (record.level !== 3 && rationale === "") {
    throw new PanelScoreError(
      "PANEL_RATIONALE_REQUIRED",
      "levels 1, 2, 4 and 5 need a one-sentence rationale (missing evidence, or the first experiment)",
    );
  }
  const coi = requireString(record.coi, "PANEL_COI_REQUIRED", "coi");
  const scoredAt = requireString(record.scored_at, "PANEL_SCORED_AT_REQUIRED", "scored_at");
  if (!Number.isFinite(Date.parse(scoredAt))) {
    throw new PanelScoreError("PANEL_SCORED_AT_INVALID", "scored_at must be an ISO 8601 date-time");
  }
  if (record.role !== undefined && record.role !== "third") {
    throw new PanelScoreError("PANEL_ROLE_INVALID", 'role, when present, must be "third"');
  }
  return {
    run_id: run.run_id,
    case_id: caseId,
    reviewer,
    level: record.level,
    decision,
    rationale,
    coi,
    scored_at: scoredAt,
    ...(record.role === "third" ? { role: "third" as const } : {}),
  };
}

function firstPassOf(line: PanelScoreLine): PanelFirstPass {
  return {
    reviewer: line.reviewer,
    level: line.level,
    decision: line.decision,
    rationale: line.rationale,
  };
}

function round4(value: number): number {
  return Math.round(value * 10_000) / 10_000;
}

/**
 * Agreement is `matching / scored` over cases with two first-pass reviewers.
 * Arbitrated cases stay in the denominator: dropping the hard ones is how a
 * panel reports agreement it did not have.
 */
export function summarizePanel(
  run: PanelRunRecord,
  lines: readonly PanelScoreLine[],
): PanelSummary {
  const byCase = new Map<string, { first: PanelScoreLine[]; third: PanelScoreLine[] }>();
  const seen = new Set<string>();
  for (const line of lines) {
    const role = line.role === "third" ? "third" : "first";
    const key = `${line.case_id}\u0000${line.reviewer}\u0000${role}`;
    if (seen.has(key)) {
      throw new PanelScoreError(
        "PANEL_DUPLICATE_LINE",
        `case ${line.case_id} already has a ${role}-pass line from reviewer ${line.reviewer}`,
      );
    }
    seen.add(key);
    let bucket = byCase.get(line.case_id);
    if (bucket === undefined) {
      bucket = { first: [], third: [] };
      byCase.set(line.case_id, bucket);
    }
    if (role === "third") bucket.third.push(line);
    else bucket.first.push(line);
  }

  const disagreements: PanelDisagreement[] = [];
  const unscored: string[] = [];
  let scored = 0;
  let matching = 0;
  let arbitrated = 0;
  let unresolved = 0;

  for (const entry of run.cases) {
    const bucket = byCase.get(entry.case_id);
    const first = bucket?.first ?? [];
    if (first.length > 2) {
      throw new PanelScoreError(
        "PANEL_TOO_MANY_REVIEWERS",
        `case ${entry.case_id} has ${first.length} first-pass reviewers; the protocol defines two`,
      );
    }
    if (first.length < 2) {
      unscored.push(entry.case_id);
      continue;
    }
    if ((bucket?.third.length ?? 0) > 1) {
      throw new PanelScoreError(
        "PANEL_DUPLICATE_THIRD",
        `case ${entry.case_id} has more than one third-reviewer line`,
      );
    }
    scored += 1;
    const [left, right] = first as [PanelScoreLine, PanelScoreLine];
    const decided = left.decision === right.decision;
    const levelGap = Math.abs(left.level - right.level);
    if (decided && levelGap < 2) {
      matching += 1;
      continue;
    }

    const third = bucket?.third[0];
    let final: PanelDecision = "stop";
    let resolvedBy: PanelDisagreement["resolved_by"] = null;
    let unresolvedReason: PanelUnresolvedReason | null = null;
    let openQuestion: string | null = null;
    if (third !== undefined && (third.decision === left.decision || third.decision === right.decision)) {
      final = third.decision;
      resolvedBy = "third_reviewer";
      arbitrated += 1;
    } else {
      // Unresolved. §4.3 fixes the final decision at `stop`, and the record has
      // to say which unresolved this is: "nobody arbitrated yet" and "the third
      // reviewer disagreed with both" are different facts for the next round.
      unresolved += 1;
      unresolvedReason = third === undefined ? "never_arbitrated" : "third_disagreed";
      openQuestion = `case ${entry.case_id}: ${left.decision} (level ${left.level}) vs ${right.decision} (level ${right.level}) — which is right?`;
    }
    disagreements.push({
      case_id: entry.case_id,
      first: first.map(firstPassOf),
      ...(third === undefined ? {} : { third: firstPassOf(third) }),
      final,
      resolved_by: resolvedBy,
      unresolved_reason: unresolvedReason,
      open_question: openQuestion,
    });
  }

  const [low, high] = wilsonInterval(matching, scored);
  const reviewers = [...new Set(lines.filter((line) => line.role !== "third").map((line) => line.reviewer))].sort();
  return {
    run_id: run.run_id,
    cases: run.cases.length,
    scored,
    agreement: scored === 0 ? 0 : round4(matching / scored),
    wilson: { point: scored === 0 ? 0 : round4(matching / scored), low, high },
    disagreements,
    unscored,
    arbitrated,
    unresolved,
    reviewers,
  };
}

function percent(value: number): string {
  return `${(value * 100).toFixed(1)}%`;
}

export function renderPanelMarkdown(summary: PanelSummary): string {
  const lines = [
    `# Expert panel agreement ${summary.run_id}`,
    "",
    `- cases in run: ${summary.cases}`,
    `- scored by both first-pass reviewers: ${summary.scored}`,
    `- agreement: ${percent(summary.agreement)} (95% CI ${percent(summary.wilson.low)}–${percent(summary.wilson.high)})`,
    `- arbitrated by a third reviewer: ${summary.arbitrated}`,
    `- unresolved: ${summary.unresolved}`,
  ];
  if (summary.unscored.length > 0) {
    lines.push(`- unscored (not in the denominator): ${summary.unscored.join(", ")}`);
  }
  lines.push("", "## Disagreements");
  if (summary.disagreements.length === 0) {
    lines.push("", `No disagreement: all ${summary.scored} scored case(s) agreed.`);
    return `${lines.join("\n")}\n`;
  }
  for (const disagreement of summary.disagreements) {
    lines.push("", `### ${disagreement.case_id}`);
    for (const pass of disagreement.first) {
      lines.push(
        `- ${pass.reviewer}: level ${pass.level} (${pass.decision}) — ${pass.rationale}`,
      );
    }
    if (disagreement.third !== undefined) {
      lines.push(
        `- third: level ${disagreement.third.level} (${disagreement.third.decision}) — ${disagreement.third.rationale}`,
      );
    }
    if (disagreement.unresolved_reason === null) {
      lines.push(`- final: ${disagreement.final} (resolved_by: ${disagreement.resolved_by})`);
    } else {
      lines.push(`- final: ${disagreement.final} (unresolved: ${disagreement.unresolved_reason})`);
      if (disagreement.open_question !== null) {
        lines.push(`- open question: ${disagreement.open_question}`);
      }
    }
  }
  return `${lines.join("\n")}\n`;
}

export function renderPanelCardsMarkdown(exported: PanelExport): string {
  const lines = [
    `# Expert panel cards ${exported.run.run_id}`,
    "",
    `- seed: ${exported.run.seed}`,
    `- presented order: ${exported.run.cases.map((entry) => entry.case_id).join(", ")}`,
    `- excluded: ${exported.run.excluded.length === 0 ? "none" : exported.run.excluded.map((entry) => `${entry.case_id} (${entry.reason})`).join(", ")}`,
  ];
  for (const card of exported.cards) {
    lines.push("", `## ${card.case_id}`, "", card.statement, "", "Constraints:");
    if (card.constraints.length === 0) lines.push("- (none)");
    for (const value of card.constraints) lines.push(`- ${String(value)}`);
    lines.push("", "Candidates:");
    for (const [index, candidate] of card.candidates.entries()) {
      lines.push(`${index + 1}. ${candidate}`);
    }
  }
  return `${lines.join("\n")}\n`;
}
