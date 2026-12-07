import type { PrincipalKind } from "./principal.js";
import type { Gate, GateDecider, GateStatus } from "./types.js";

export class GateError extends Error {
  readonly code: string;

  constructor(code: string, message: string) {
    super(message);
    this.name = "GateError";
    this.code = code;
  }
}

/**
 * Who is deciding, and what human approval stands behind a waiver (`#166`).
 *
 * The principal comes from the deployment (see `principal.ts`), never from a
 * request body: a caller that could label itself `human` would make the
 * human-only rules decorative.
 */
export interface GateDecision {
  principal: { id: string; kind: PrincipalKind };
  /** The human approval record that authorised a waiver; `null` otherwise. */
  approval_id?: string | null;
}

/**
 * Map a principal to the schema's `decided_by` enum.
 *
 * `data/schemas/gate.schema.json` allows `rule | model | human`, and `#166` does
 * not migrate it: an agent's decision is a model decision and a service's is an
 * automated rule decision, while the audit event carries the true
 * `principal_kind`. Adding an `agent` value would be a schema change, which is
 * a different card.
 */
export function deciderOf(kind: PrincipalKind): GateDecider {
  return kind === "human" ? "human" : kind === "agent" ? "model" : "rule";
}

export function decideGate(
  gate: Gate,
  status: GateStatus,
  decision: GateDecision,
  reason: string | null = null,
  now = new Date().toISOString(),
): Gate {
  const isHard = gate.hard !== false;
  const human = decision.principal.kind === "human";
  // A hard gate is passed by a human; a waiver is, whatever the gate's weight.
  const needsHuman = status === "waived" || (isHard && status === "pass");

  if (needsHuman && !human) {
    throw new GateError(
      "HUMAN_REQUIRED",
      `Gate ${gate.id} can only be passed or waived by a human; ${decision.principal.kind} ${decision.principal.id} cannot.`,
    );
  }

  // A waiver is one piece of evidence in two halves: why, and which human
  // approval. Supplying only one is not partial progress, and reporting one
  // code for either half keeps a caller from reading "reason accepted" into it.
  if (status === "waived") {
    const approval = (decision.approval_id ?? "").trim();
    if (reason === null || reason.trim() === "" || approval === "") {
      throw new GateError(
        "APPROVAL_REQUIRED",
        `A waived gate needs a non-empty reason and the id of the human approval that authorised it: ${gate.id}`,
      );
    }
  }

  return {
    ...gate,
    status,
    decided_by: deciderOf(decision.principal.kind),
    reason,
    decided_at: now,
  };
}

export function blockingGates(gates: Gate[]): Gate[] {
  return gates.filter(
    (g) => g.hard !== false && (g.status === "fail" || g.status === "unknown"),
  );
}

export function gatesPromote(gates: Gate[]): boolean {
  return blockingGates(gates).length === 0;
}
