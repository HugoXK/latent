import { blockingGates, gatesPromote } from "./gates.js";
import type {
  Gate,
  Idea,
  IdeaStatus,
  Promotion,
  PromotionActor,
  PromotionMode,
} from "./types.js";

const ALLOWED: Record<IdeaStatus, readonly IdeaStatus[]> = {
  fragment: ["developed"],
  developed: ["incubating", "verifying", "parked", "killed"],
  incubating: ["verifying", "parked", "killed"],
  verifying: ["viable", "parked", "killed"],
  viable: ["briefed", "parked", "killed"],
  briefed: ["learned"],
  learned: [],
  // A parked idea returns to any state it could be parked from: revive restores
  // the last park event's `from`, and a `viable` idea must not come back as
  // `developed` (#203 finding 2).
  parked: ["developed", "incubating", "verifying", "viable", "killed"],
  killed: [],
};

export class TransitionError extends Error {
  readonly code: string;

  constructor(code: string, message: string) {
    super(message);
    this.name = "TransitionError";
    this.code = code;
  }
}

/**
 * `#158`: a refusal from the promotion rule itself, kept apart from
 * `TransitionError` so the HTTP edge can answer `422 NOT_PROMOTABLE` and the CLI
 * can name it, while an illegal state move still answers `409`. It extends
 * `TransitionError` because every promotion that fails is a move that did not
 * happen; the code carries the distinction.
 */
export class PromotionError extends TransitionError {
  /**
   * The issue list the HTTP edge answers in `details`. It carries the same
   * `BLOCKING_GATES: <ids>` string the brief compiler used to raise for the
   * gate case, so the status and the body shape a caller already handles do
   * not move when the refusal starts in the rule instead of the compiler.
   */
  readonly details: string[];

  constructor(code: string, message: string, details: string[] = []) {
    super(code, message);
    this.name = "PromotionError";
    this.details = details;
  }
}

export function canTransition(from: IdeaStatus, to: IdeaStatus): boolean {
  return ALLOWED[from].includes(to);
}

export interface PromoteOptions {
  /** `gates` rests on the recorded gate results; `waiver` records a human waiver. */
  mode?: PromotionMode;
  /** Required when `mode` is `waiver`; stored verbatim, never inferred. */
  reason?: string | null;
  now?: string;
}

/**
 * `#158`: the only path to `viable`. Structure is enforced by the idea schema
 * (a viable row without `promotion` fails `assertValid`); this function is the
 * semantics — the gates must actually pass, and a waiver needs a human and a
 * reason.
 *
 * A waiver records *who* took the decision; it does not waive a blocking gate.
 * A gate that is `fail` or `unknown` is waived through `decideGate`, which
 * requires a human and a reason of its own.
 */
interface PromotionDecision {
  mode: PromotionMode;
  at: string;
  reason: string | null;
}

/**
 * The option half of the rule. `options.reason` comes from JSON or argv, so its
 * *type* is a runtime fact; a non-string would reach `reason.trim()` below as a
 * TypeError and the HTTP edge would answer 500, so it is refused here as the
 * same rule refusal a blank reason gets. Shared by `promote()` and
 * `repairPromotion()` so both entries are admitted by one implementation.
 */
function readPromotionOptions(options: PromoteOptions): PromotionDecision {
  const mode: PromotionMode = options.mode ?? "gates";
  const at = options.now ?? new Date().toISOString();
  const reason = options.reason ?? null;
  if (reason !== null && typeof reason !== "string") {
    throw new PromotionError(
      "REASON_REQUIRED",
      `A promotion reason must be a string when present, got ${typeof reason}.`,
    );
  }
  if (mode !== "gates" && mode !== "waiver") {
    throw new PromotionError(
      "INVALID_PROMOTION_MODE",
      `promotion mode must be "gates" or "waiver", got "${String(mode)}"`,
    );
  }
  return { mode, at, reason };
}

function assertWaiverAllowed(
  actor: PromotionActor,
  mode: PromotionMode,
  reason: string | null,
): void {
  if (mode !== "waiver") return;
  if (actor.kind !== "human") {
    throw new PromotionError(
      "HUMAN_REQUIRED",
      `A promotion waiver needs a human actor, got "${actor.kind}".`,
    );
  }
  if (reason === null || reason.trim() === "") {
    throw new PromotionError(
      "REASON_REQUIRED",
      "A promotion waiver needs a reason.",
    );
  }
}

function assertPromotable(gates: Gate[]): void {
  // `gatesPromote` (not a local filter) so the rule has exactly one
  // implementation: the predicate the compiler and the readiness projection
  // already use.
  if (!gatesPromote(gates)) {
    const blocking = blockingGates(gates);
    throw new PromotionError(
      "NOT_PROMOTABLE",
      `Blocking gates: ${blocking.map((gate) => gate.id).join(", ")}`,
      [`BLOCKING_GATES: ${blocking.map((gate) => gate.id).join(", ")}`],
    );
  }
  // A viable row without gate ids is refused by the schema (`minItems: 1`), so
  // the refusal has to name the rule here rather than surface as a store error.
  if (gates.length === 0) {
    throw new PromotionError(
      "NOT_PROMOTABLE",
      "A promotion needs at least one gate: no gate evidence was recorded.",
    );
  }
}

function withPromotion(
  idea: Idea,
  gates: Gate[],
  actor: PromotionActor,
  status: IdeaStatus,
  decision: PromotionDecision,
): Idea {
  return {
    ...idea,
    status,
    version: idea.version + 1,
    updated_at: decision.at,
    promotion: {
      actor,
      at: decision.at,
      gate_ids: gates.map((gate) => gate.id),
      mode: decision.mode,
      reason: decision.reason,
    },
  };
}

export function promote(
  idea: Idea,
  gates: Gate[],
  actor: PromotionActor,
  options: PromoteOptions = {},
): Idea {
  const decision = readPromotionOptions(options);
  if (!canTransition(idea.status, "viable")) {
    throw new TransitionError(
      "ILLEGAL_TRANSITION",
      `Cannot move from ${idea.status} to viable`,
    );
  }
  assertWaiverAllowed(actor, decision.mode, decision.reason);
  assertPromotable(gates);
  return withPromotion(idea, gates, actor, "viable", decision);
}

/**
 * ADR 0102, migration boundary (#641): a row written before `#158` is `viable`
 * or `briefed` with no promotion record, and the root schema now refuses every
 * write of that shape. `applyAssumptionDecision` used to rewrite such a row, so
 * the caller saw a raw schema error (`400 SCHEMA_INVALID`) for a row it did not
 * create. This is the honest repair: the caller records the promotion now, from
 * the gate results the store already holds, under the same human/waiver rules
 * as a first promotion, and the status stays where it is. A row that already
 * carries a record is refused — this is not a second promotion path.
 */
export function repairPromotion(
  idea: Idea,
  gates: Gate[],
  actor: PromotionActor,
  options: PromoteOptions = {},
): Idea {
  if (
    (idea.status !== "viable" && idea.status !== "briefed") ||
    idea.promotion !== undefined
  ) {
    throw new PromotionError(
      "REPAIR_NOT_APPLICABLE",
      `Idea ${idea.id} is ${idea.status}${idea.promotion === undefined ? "" : " with a promotion record"}; ` +
        "only a viable or briefed row written before #158 (no record) can be repaired.",
    );
  }
  const decision = readPromotionOptions(options);
  assertWaiverAllowed(actor, decision.mode, decision.reason);
  assertPromotable(gates);
  return withPromotion(idea, gates, actor, idea.status, decision);
}
const RESTORED_ACTOR_KINDS: readonly PromotionActor["kind"][] = [
  "rule",
  "model",
  "human",
];
const RESTORED_MODES: readonly PromotionMode[] = ["gates", "waiver"];
const ISO_DATE_TIME =
  /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:\d{2})$/;

function nonEmptyString(value: unknown): value is string {
  return typeof value === "string" && value.trim() !== "";
}

function refuseRestore(detail: string): never {
  throw new PromotionError(
    "INVALID_PROMOTION_RESTORE",
    `A restored promotion record ${detail}; a revive may only put back the record its history holds.`,
  );
}

/**
 * `#545` finding 1: `transition` is where a restored record is accepted for the
 * revive hatch, so it is where the record's coherence is enforced. The checks
 * are shape and sequence only — at least one `gate_ids` entry, a known actor, an
 * `at` that is not in the future — because that is what can be known here: the
 * function cannot resolve an id against the idea's gates, and it cannot tell a
 * record read from the version history from one a caller wrote. A record that
 * claims no gate ran, or that is dated after the move it is supposed to justify,
 * is refused instead of being written onto the row.
 */
function assertRestorablePromotion(
  record: unknown,
  now: string,
): asserts record is Promotion {
  if (typeof record !== "object" || record === null || Array.isArray(record)) {
    refuseRestore("must be an object");
  }
  const candidate = record as Record<string, unknown>;
  const actor = candidate.actor;
  if (typeof actor !== "object" || actor === null || Array.isArray(actor)) {
    refuseRestore("needs an actor");
  }
  const { kind, id } = actor as Record<string, unknown>;
  if (!RESTORED_ACTOR_KINDS.includes(kind as PromotionActor["kind"])) {
    refuseRestore('needs an actor kind of "rule", "model" or "human"');
  }
  if (id !== undefined && !nonEmptyString(id)) {
    refuseRestore("needs an actor id that is a non-empty string when present");
  }
  const gateIds = candidate.gate_ids;
  if (!Array.isArray(gateIds) || gateIds.length === 0) {
    refuseRestore("needs at least one gate id");
  }
  if (!gateIds.every(nonEmptyString)) {
    refuseRestore("needs every gate id to be a non-empty string");
  }
  const at = candidate.at;
  if (
    typeof at !== "string" ||
    !ISO_DATE_TIME.test(at) ||
    Number.isNaN(Date.parse(at))
  ) {
    refuseRestore("needs an ISO date-time in at");
  }
  if (Date.parse(at) > Date.parse(now)) {
    refuseRestore(`cannot be dated ${at}, which is after this transition at ${now}`);
  }
  if (!RESTORED_MODES.includes(candidate.mode as PromotionMode)) {
    refuseRestore('needs a mode of "gates" or "waiver"');
  }
}

export interface TransitionOptions {
  /**
   * `#158`: the promotion record a *revive* puts back. In production
   * `reviveIdea` reads it from the stored version history, and restoring it is
   * not a second promotion path — any other move to `viable` still has to go
   * through `promote()`. `transition` cannot see where a caller got the record,
   * so it is a claim, not evidence: `assertRestorablePromotion` checks that it is
   * a coherent record (at least one `gate_ids` entry, a known actor, an `at` that
   * is not in the future), never that those gates ran. `#545` finding 2: the
   * earlier wording said "never a caller's claim", which is the opposite of what
   * this function can know.
   */
  restore?: Promotion;
}

export function transition(
  idea: Idea,
  to: IdeaStatus,
  now = new Date().toISOString(),
  options: TransitionOptions = {},
): Idea {
  // `#158`: `viable` is reachable only through `promote()`, which carries the
  // gate evidence. Refused before the ALLOWED lookup so the message names the
  // rule instead of "illegal transition". A revive passes the record it read
  // back from the history, because it is not promoting anything new.
  if (to === "viable") {
    if (options.restore === undefined) {
      throw new PromotionError(
        "PROMOTION_REQUIRED",
        `Cannot move from ${idea.status} to viable: call promote() with the gate evidence.`,
      );
    }
    // `#545` finding 1: the hatch that restores a record used to write whatever
    // object it was handed, so `gate_ids: []` reached `viable`. Coherence is
    // checked at the point of acceptance; provenance is not knowable here.
    assertRestorablePromotion(options.restore, now);
  }
  if (!canTransition(idea.status, to)) {
    throw new TransitionError(
      "ILLEGAL_TRANSITION",
      `Cannot move from ${idea.status} to ${to}`,
    );
  }
  if (to === "developed" && idea.hypotheses.length === 0) {
    throw new TransitionError(
      "NO_HYPOTHESES",
      "A developed idea needs at least one hypothesis.",
    );
  }
  if (to === "verifying") {
    const blocking = idea.assumptions.filter(
      (a) => a.risk === "high" && a.status === "unconfirmed",
    );
    if (blocking.length > 0) {
      throw new TransitionError(
        "BLOCKING_ASSUMPTIONS",
        `Confirm or refute: ${blocking.map((a) => a.id).join(", ")}`,
      );
    }
  }
  // The record describes a row that is `viable` or `briefed`, so any other move
  // drops it from the new version. It is not lost: the version that carried it
  // is history, and `revive` reads it back from there.
  const promoted = to === "viable" || to === "briefed";
  const { promotion: _dropped, ...rest } = idea;
  return {
    ...rest,
    ...(promoted
      ? { promotion: options.restore ?? idea.promotion }
      : {}),
    status: to,
    version: idea.version + 1,
    updated_at: now,
  };
}
