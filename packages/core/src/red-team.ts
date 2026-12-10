import type { ConstraintState } from "./constraints.js";
import type { PrincipalRef, Suggestion, SuggestionBook } from "./suggestions.js";
import type { Assumption, Claim, Gate, Hypothesis, Idea } from "./types.js";

/**
 * The adversarial critic `docs/architecture.md` names, as a suggestion producer
 * (#576).
 *
 * The critic's whole output is a proposal. It reads an idea and the rows around
 * it, writes `risk`, `falsifier` and `counterexample` suggestions through
 * `SuggestionBook.propose`, and stops. It cannot accept, edit or withdraw a
 * suggestion, and it never writes a claim, gate, assumption or idea transition:
 * "a model proposes, a human decides" is enforced by the state machine in
 * `suggestions.ts`, not by this module's restraint. Keeping the deterministic
 * rules here (rather than behind a model call) is deliberate: the minimum
 * critic needs no network, no key and no provider, so it can run on every idea.
 */

export type RedTeamKind = "risk" | "falsifier" | "counterexample";

/** The kinds, in the order a report shows them. */
export const RED_TEAM_KINDS: readonly RedTeamKind[] = [
  "risk",
  "falsifier",
  "counterexample",
];

export type RedTeamTargetType =
  | "idea"
  | "hypothesis"
  | "assumption"
  | "gate"
  | "claim"
  | "constraint";

export interface RedTeamTarget {
  type: RedTeamTargetType;
  id: string;
}

export type RedTeamSeverity = "low" | "medium" | "high";

/** One hostile observation, before it becomes a suggestion. */
export interface RedTeamFinding {
  kind: RedTeamKind;
  severity: RedTeamSeverity;
  target: RedTeamTarget;
  /** A stable pointer into the input, e.g. `gate:gat_1234`. Never empty. */
  provenance: string;
  title: string;
  rationale: string;
  /** The observation that would defeat the claim or plan. */
  falsifier: string;
}

export interface RedTeamInput {
  idea: Idea;
  claims?: readonly Claim[];
  gates?: readonly Gate[];
  constraint?: ConstraintState | null;
}

/** A suggestion the critic produced, with the finding it came from. */
export interface RedTeamProposal {
  suggestion: Suggestion;
  finding: RedTeamFinding;
}

export interface RedTeamResult {
  idea_id: string;
  findings: RedTeamFinding[];
  created: RedTeamProposal[];
  /** Findings a previous run already proposed (same stable key, not withdrawn). */
  skipped: RedTeamProposal[];
}

export type RedTeamErrorCode = "REDTEAM_INVALID_FINDING";

export class RedTeamError extends Error {
  constructor(
    readonly code: RedTeamErrorCode,
    message: string,
  ) {
    super(message);
    this.name = "RedTeamError";
  }
}

/**
 * The key a re-run compares on. It deliberately includes the title: a changed
 * rule that names a different defect is a new proposal, not a duplicate.
 */
export function redTeamKey(finding: RedTeamFinding): string {
  return `${finding.kind}|${finding.provenance}|${finding.title}`;
}

function quote(text: string): string {
  const collapsed = text.replace(/\s+/g, " ").trim();
  return JSON.stringify(collapsed);
}

function isBlank(value: string | null | undefined): boolean {
  return value === null || value === undefined || value.trim() === "";
}

function unconfirmedAssumption(assumption: Assumption): RedTeamFinding {
  return {
    kind: "risk",
    severity: assumption.risk === "high" ? "high" : assumption.risk === "medium" ? "medium" : "low",
    target: { type: "assumption", id: assumption.id },
    provenance: `assumption:${assumption.id}`,
    title: `Unconfirmed assumption: ${quote(assumption.statement)}`,
    rationale:
      "The assumption has no human decision yet, so every hypothesis that depends on it is conditional. " +
      "It is a risk to the plan, not evidence against it.",
    falsifier:
      "Produce one observation that contradicts the assumption, attach its source, then confirm or refute the assumption.",
  };
}

function confirmedWithoutEvidence(assumption: Assumption): RedTeamFinding {
  return {
    kind: "risk",
    severity: assumption.risk === "high" ? "high" : "medium",
    target: { type: "assumption", id: assumption.id },
    provenance: `assumption:${assumption.id}`,
    title: `Confirmed assumption without an evidence reference: ${quote(assumption.statement)}`,
    rationale:
      "The assumption is marked confirmed but carries no evidence_ref, so a later reader cannot audit the confirmation. " +
      "Confidence without an attributable record is the failure the ledger exists to prevent.",
    falsifier:
      "Re-open the assumption unless a source span can be attached; a confirmation nobody can inspect is not evidence.",
  };
}

function undecidedGate(gate: Gate): RedTeamFinding {
  const falsifier = isBlank(gate.falsifier)
    ? `Run the cheapest observation named by the criteria: ${quote(gate.criteria)}`
    : gate.falsifier;
  return {
    kind: "falsifier",
    severity: gate.hard === true ? "high" : "medium",
    target: { type: "gate", id: gate.id },
    provenance: `gate:${gate.id}`,
    title: `Undecided gate: ${quote(gate.name)}`,
    rationale:
      `The gate is ${gate.status}, so the plan has not survived it. ` +
      (gate.hard === true ? "It is hard: a pass needs a human decision." : "It can still be decided or waived with a reason."),
    falsifier,
  };
}

function failedGate(gate: Gate): RedTeamFinding {
  return {
    kind: "counterexample",
    severity: gate.hard === true ? "high" : "medium",
    target: { type: "gate", id: gate.id },
    provenance: `gate:${gate.id}`,
    title: `Failed gate stands as a counterexample: ${quote(gate.name)}`,
    rationale:
      "A failed gate is a recorded observation against the current plan. " +
      "Proceeding without changing the plan, the readout or the scope would treat a counterexample as a formality.",
    falsifier: isBlank(gate.falsifier)
      ? `Re-read the criteria and record the observation that failed: ${quote(gate.criteria)}`
      : gate.falsifier,
  };
}

function nonHumanHardPass(gate: Gate): RedTeamFinding {
  return {
    kind: "risk",
    severity: "high",
    target: { type: "gate", id: gate.id },
    provenance: `gate:${gate.id}`,
    title: `Hard gate passed without a human: ${quote(gate.name)}`,
    rationale: `The gate records decided_by=${quote(gate.decided_by)}, not human. A model or rule decision on a hard gate is not a pass.`,
    falsifier:
      "Re-open the gate and have a human record the decision with their approval id; a model pass is rejected by the gate engine.",
  };
}

function shakyClaim(claim: Claim): RedTeamFinding {
  const contradicted = claim.status === "contradicted";
  return {
    kind: contradicted ? "counterexample" : "risk",
    severity: contradicted ? "high" : claim.status === "unsupported" ? "high" : "medium",
    target: { type: "claim", id: claim.id },
    provenance: `claim:${claim.id}`,
    title: `${contradicted ? "Contradicted" : "Unverified"} claim: ${quote(claim.text)}`,
    rationale:
      `The claim is ${claim.status}, so it cannot carry a verified step in the plan. ` +
      (contradicted
        ? "A source span contradicts it; the plan must change or the claim must be withdrawn."
        : "It needs a source span before it can be cited as evidence."),
    falsifier: `Attach a source span that supports ${quote(claim.text)}, or reword and re-judge the claim.`,
  };
}

function unsupportedHypothesis(hypothesis: Hypothesis): RedTeamFinding {
  return {
    kind: "risk",
    severity: hypothesis.confidence >= 0.9 ? "high" : "medium",
    target: { type: "hypothesis", id: hypothesis.id },
    provenance: `hypothesis:${hypothesis.id}`,
    title: `High-confidence hypothesis with no claims: ${quote(hypothesis.statement)}`,
    rationale:
      `The hypothesis is stated at confidence ${hypothesis.confidence.toFixed(2)} but names no claim, ` +
      "so its confidence is not grounded in the ledger. This is a single point of failure for the idea.",
    falsifier:
      "Name the claims the confidence rests on, or lower the confidence until a discriminating observation exists.",
  };
}

function sharedEvidence(
  idea: Idea,
  assumptions: readonly Assumption[],
): RedTeamFinding[] {
  const byEvidence = new Map<string, Assumption[]>();
  for (const assumption of assumptions) {
    const ref = assumption.evidence_ref?.trim() ?? "";
    if (ref === "") continue;
    const bucket = byEvidence.get(ref) ?? [];
    bucket.push(assumption);
    byEvidence.set(ref, bucket);
  }
  const findings: RedTeamFinding[] = [];
  for (const [ref, bucket] of [...byEvidence.entries()].sort(([a], [b]) => a.localeCompare(b))) {
    if (bucket.length < 2) continue;
    const first = bucket[0]!;
    findings.push({
      kind: "risk",
      severity: "high",
      target: { type: "assumption", id: first.id },
      provenance: `evidence:${ref}`,
      title: `Single point of failure: ${bucket.length} assumptions share one evidence record`,
      rationale:
        `Assumptions ${bucket.map((assumption) => assumption.id).join(", ")} all cite ${quote(ref)}. ` +
        `If that record is wrong, every one of them falls together, including ${quote(first.statement)}.`,
      falsifier: `Check ${quote(ref)} independently; if it does not survive, refute each assumption that relies on it.`,
    });
  }
  return findings;
}

function blockingConstraint(constraint: ConstraintState): RedTeamFinding | null {
  if (constraint.blocking_unknowns.length === 0) return null;
  const names = constraint.blocking_unknowns;
  return {
    kind: "risk",
    severity: "high",
    target: { type: "constraint", id: "blocking" },
    provenance: "constraint:blocking",
    title: `Blocking constraint${names.length === 1 ? "" : "s"} unanswered: ${names.slice(0, 3).map(quote).join(", ")}`,
    rationale:
      "The constraint state still marks these variables as blocking, so the idea has not cleared the interview. " +
      "Developing a plan past them would hide the unknown rather than resolve it.",
    falsifier:
      "Answer the blocking question or record why it is out of scope; an unanswered blocking variable is not a pass.",
  };
}

/**
 * The deterministic critic. Pure: no store, no clock, no model, no I/O. The
 * same input always produces the same ordered findings, which is what makes a
 * re-run safe and the tests stable.
 */
export function redTeamFindings(input: RedTeamInput): RedTeamFinding[] {
  const findings: RedTeamFinding[] = [];
  const claims = input.claims ?? [];
  const gates = input.gates ?? [];

  for (const assumption of input.idea.assumptions) {
    if (assumption.status === "unconfirmed") {
      findings.push(unconfirmedAssumption(assumption));
    } else if (assumption.status === "confirmed" && isBlank(assumption.evidence_ref)) {
      findings.push(confirmedWithoutEvidence(assumption));
    }
  }

  for (const gate of gates) {
    if (gate.status === "unknown") {
      findings.push(undecidedGate(gate));
    } else if (gate.status === "fail") {
      findings.push(failedGate(gate));
    } else if (gate.status === "pass" && gate.hard === true && gate.decided_by !== "human") {
      findings.push(nonHumanHardPass(gate));
    }
  }

  for (const claim of claims) {
    if (claim.status !== "verified") findings.push(shakyClaim(claim));
  }

  for (const hypothesis of input.idea.hypotheses) {
    if (hypothesis.confidence >= 0.8 && (hypothesis.claim_ids ?? []).length === 0) {
      findings.push(unsupportedHypothesis(hypothesis));
    }
  }

  findings.push(...sharedEvidence(input.idea, input.idea.assumptions));

  const blocking = input.constraint ? blockingConstraint(input.constraint) : null;
  if (blocking) findings.push(blocking);

  return findings.sort(compareFindings);
}

const SEVERITY_RANK: Readonly<Record<RedTeamSeverity, number>> = {
  high: 0,
  medium: 1,
  low: 2,
};

function compareFindings(a: RedTeamFinding, b: RedTeamFinding): number {
  const kind = RED_TEAM_KINDS.indexOf(a.kind) - RED_TEAM_KINDS.indexOf(b.kind);
  if (kind !== 0) return kind;
  const severity = SEVERITY_RANK[a.severity] - SEVERITY_RANK[b.severity];
  if (severity !== 0) return severity;
  return redTeamKey(a).localeCompare(redTeamKey(b));
}

function assertFinding(finding: RedTeamFinding): void {
  if (!RED_TEAM_KINDS.includes(finding.kind)) {
    throw new RedTeamError("REDTEAM_INVALID_FINDING", `unknown red-team kind: ${finding.kind}`);
  }
  if (finding.provenance.trim() === "" || finding.target.id.trim() === "") {
    throw new RedTeamError(
      "REDTEAM_INVALID_FINDING",
      `red-team finding needs a non-empty provenance and target: ${finding.title}`,
    );
  }
  if (finding.title.trim() === "" || finding.rationale.trim() === "" || finding.falsifier.trim() === "") {
    throw new RedTeamError(
      "REDTEAM_INVALID_FINDING",
      `red-team finding needs a title, rationale and falsifier: ${finding.provenance}`,
    );
  }
}

/** The payload a suggestion keeps; the report and the row say the same thing. */
export function findingPayload(finding: RedTeamFinding): Record<string, unknown> {
  return {
    red_team: true,
    stable_key: redTeamKey(finding),
    severity: finding.severity,
    provenance: finding.provenance,
    target: { ...finding.target },
    title: finding.title,
    rationale: finding.rationale,
    falsifier: finding.falsifier,
  };
}

/**
 * Persist findings as proposals. The book owns the transition table; this
 * function only calls `propose`. A finding whose stable key is already in a
 * non-withdrawn suggestion is skipped, so running the critic on every deploy
 * does not bury the human in duplicates. A withdrawn finding may be proposed
 * again: withdrawal says "not this", not "never again".
 */
export function proposeRedTeam(
  book: SuggestionBook,
  input: RedTeamInput,
  proposer: PrincipalRef,
): RedTeamResult {
  const findings = redTeamFindings(input);
  for (const finding of findings) assertFinding(finding);

  const seen = new Map(
    book
      .list(input.idea.id)
      .filter((suggestion) => suggestion.status !== "withdrawn")
      .map((suggestion) => [String(suggestion.payload["stable_key"] ?? ""), suggestion]),
  );

  const created: RedTeamProposal[] = [];
  const skipped: RedTeamProposal[] = [];
  for (const finding of findings) {
    const key = redTeamKey(finding);
    const existing = seen.get(key);
    if (existing) {
      skipped.push({ finding, suggestion: existing });
      continue;
    }
    // The book validates the proposal; a refusal is re-thrown unchanged so the
    // CLI reports the real suggestion code instead of inventing one.
    const suggestion = book.propose({
      idea_id: input.idea.id,
      kind: finding.kind,
      payload: findingPayload(finding),
      principal: proposer,
    });
    created.push({ finding, suggestion });
  }

  return { idea_id: input.idea.id, findings, created, skipped };
}

/**
 * A stable report for a terminal. Findings are data: a hostile sentence in a
 * hypothesis is quoted, never executed or followed.
 */
export function renderRedTeamMarkdown(result: RedTeamResult): string {
  const lines: string[] = [];
  lines.push(`# Red team: ${result.idea_id}`, "");
  lines.push(
    `${result.findings.length} finding${result.findings.length === 1 ? "" : "s"}; ` +
      `${result.created.length} proposed, ${result.skipped.length} already proposed.`,
    "",
  );
  if (result.findings.length === 0) {
    lines.push(
      "No adversarial findings: every assumption carries evidence, every gate is decided and every claim is verified.",
      "",
    );
    return lines.join("\n");
  }

  const suggestionByKey = new Map<string, string>();
  for (const proposal of [...result.created, ...result.skipped]) {
    suggestionByKey.set(redTeamKey(proposal.finding), proposal.suggestion.id);
  }

  for (const finding of result.findings) {
    const id = suggestionByKey.get(redTeamKey(finding));
    lines.push(`## ${finding.kind}: ${finding.title}`);
    lines.push("");
    lines.push(`- severity: ${finding.severity}`);
    lines.push(`- provenance: ${finding.provenance}`);
    if (id) lines.push(`- suggestion: ${id}`);
    lines.push("");
    lines.push(finding.rationale);
    lines.push("");
    lines.push(`Falsifier: ${finding.falsifier}`);
    lines.push("");
  }
  lines.push(
    "These are proposals. A human accepts or rejects each one; the critic cannot.",
    "",
  );
  return lines.join("\n");
}
