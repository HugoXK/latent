import { blockingQuestions } from "./constraints.js";
import type { ConstraintState, QuestionDefinition } from "./constraints.js";
import { DiversityError, assertDiversity, hypothesisVariants } from "./diversity.js";
import { blockingGates } from "./gates.js";
import { blocksBrief, contradictedClaims, validateLedger } from "./ledger.js";
import type { Claim, Gate, Idea } from "./types.js";

/**
 * #503: a read-only projection of the predicates `compileBrief` refuses on.
 *
 * The projection never decides, writes or reorders. It exists so a reader can
 * see why a brief would be refused before pressing Compile. `compileBrief` is
 * still the authority: it re-verifies the claims, and its refusal is the one
 * that counts. `ready` therefore means "this record has no blocker the
 * projection knows about", not "the compiler has already passed".
 */
export type ReadinessTarget = "margin" | "ledger" | "gates" | "exposures";

export interface ReadinessBlocker {
  code: string;
  message: string;
  /** Presentation hint only: where a person can clear it. Never a decision. */
  target: ReadinessTarget;
  ref?: string;
}

export interface ReadinessQuestion {
  variable: string;
  prompt: string;
}

export interface IdeaReadiness {
  ready: boolean;
  blockers: ReadinessBlocker[];
  blocking_questions: ReadinessQuestion[];
}

export interface ReadinessInput {
  idea: Idea;
  claims: Claim[];
  gates: Gate[];
  constraint: ConstraintState;
  questions: QuestionDefinition[];
}

export function ideaReadiness(input: ReadinessInput): IdeaReadiness {
  const blockers: ReadinessBlocker[] = [];
  const blocking = blockingQuestions(input.constraint, input.questions);

  for (const question of blocking) {
    blockers.push({
      code: "BLOCKING_CONSTRAINT",
      message: question.prompt,
      target: "margin",
      ref: question.variable,
    });
  }

  for (const assumption of input.idea.assumptions) {
    if (assumption.risk === "high" && assumption.status === "unconfirmed") {
      blockers.push({
        code: "BLOCKING_ASSUMPTION",
        message: assumption.statement,
        target: "margin",
        ref: assumption.id,
      });
    }
  }

  // The ledger validates the row it has. A verified claim without a span, or a
  // grade-C component marked verified, is already a defect.
  for (const issue of validateLedger(input.claims)) {
    blockers.push({
      code: issue.code,
      message: issue.message,
      target: "ledger",
      ref: issue.claimId,
    });
  }

  // `compileBrief` refuses these two statuses even when the ledger itself is
  // formally valid: the row is well formed, the evidence is not there. The
  // predicates come from the ledger so the projection cannot drift from it.
  for (const claim of input.claims.filter(blocksBrief)) {
    blockers.push({
      code: "UNSUPPORTED_CLAIM",
      message: `Unsupported claim: ${claim.text}`,
      target: "ledger",
      ref: claim.id,
    });
  }
  for (const claim of contradictedClaims(input.claims)) {
    blockers.push({
      code: "CONTRADICTED_CLAIM",
      message: `Contradicted claim: ${claim.text}`,
      target: "ledger",
      ref: claim.id,
    });
  }

  for (const gate of blockingGates(input.gates)) {
    blockers.push({
      code: "BLOCKING_GATE",
      message: `${gate.name} is ${gate.status}`,
      target: "gates",
      ref: gate.id,
    });
  }

  // Three readings that collapsed into one sentence are one reading with three
  // labels. `compileBrief` throws on it too; naming it here avoids a "ready"
  // button that fails for a reason no decision can clear.
  try {
    assertDiversity(hypothesisVariants(input.idea.hypotheses));
  } catch (error) {
    if (error instanceof DiversityError) {
      blockers.push({
        code: error.code,
        message: error.message,
        target: "exposures",
      });
    } else {
      throw error;
    }
  }

  return {
    ready: blockers.length === 0,
    blockers,
    blocking_questions: blocking.map((question) => ({
      variable: question.variable,
      prompt: question.prompt,
    })),
  };
}
