import { BiosafetyError } from "./biosafety.js";
import {
  BriefValidationError,
  compileBrief as compileBriefDocument,
} from "./compiler.js";
import {
  ConstraintAnswerError,
  ConstraintError,
  answerConstraint as applyConstraintAnswer,
  blockingQuestions,
  createConstraintState,
  findQuestion,
  isDecimalLiteral,
  nextQuestion as selectNextQuestion,
  questionApplies,
  questionKind,
} from "./constraints.js";
import type { ConstraintState, QuestionDefinition } from "./constraints.js";
import {
  attachClaimSource as attachSourceToClaim,
  sourceEventPayload,
  verifyClaimSources as verifySourcesOfClaim,
} from "./claim-sources.js";
import type {
  AttachSourceInput,
  AttachSourceResult,
  VerifySourcesResult,
} from "./claim-sources.js";
import {
  reverifyClaim,
  snapshotClaim,
} from "./claim-versioning.js";
import type { SourceChange } from "./claim-versioning.js";
import { develop as developIdea } from "./develop.js";
import { verifyEvidence } from "./evidence.js";
import { existenceValidator, type ExistenceProvider } from "./existence.js";
import { validateLedger } from "./ledger.js";
import { decideGate as applyGateDecision, deciderOf } from "./gates.js";
import { newId } from "./ids.js";
import { developEdges } from "./memory.js";
import { observationsFromOutcomes, questionPriors } from "./priors.js";
import type { QuestionPrior } from "./priors.js";
import { ideaReadiness } from "./readiness.js";
import type { IdeaReadiness } from "./readiness.js";
import {
  RESURFACING_DECISION_EVENTS,
  resurfacingStableId,
} from "./resurfacing.js";
import type {
  ResurfacingDecision,
  ResurfacingEventData,
  ResurfacingEventResult,
  ResurfacingEventType,
} from "./resurfacing.js";
import type { AgentRuntime, Reconstructor } from "./ports.js";
import type { PrincipalRef } from "./suggestions.js";
import {
  PromotionError,
  TransitionError,
  promote as applyPromotion,
  transition,
} from "./state.js";
import type { TasteSignal } from "./taste.js";
import type {
  Brief,
  BriefExtraSection,
  Claim,
  Fragment,
  FragmentKind,
  Gate,
  GateStatus,
  Idea,
  IdeaStatus,
  MemoryEdge,
  Outcome,
  PageCursor,
  Privacy,
  Promotion,
  PromotionActor,
  PromotionMode,
  Source,
} from "./types.js";
import type { VerticalPack } from "./vertical.js";
import { LOCAL_PRINCIPAL } from "./principal.js";
import type { Principal } from "./principal.js";
import { DeterministicClaimVerifier } from "./verifier.js";
import type { ClaimVerification } from "./verifier.js";
import type { ContentSnapshot } from "./snapshots.js";

/**
 * The subset of `@latent/store` the use cases need. It is declared here so
 * `@latent/core` stays free of a dependency on the concrete store; a `Store`
 * instance satisfies it structurally.
 */
export interface ApplicationStore {
  putFragment(fragment: Fragment, ownerId: string): void;
  getFragment(id: string, ownerId: string): Fragment | null;
  putIdea(idea: Idea, ownerId: string): void;
  getIdea(id: string, ownerId: string): Idea | null;
  putClaims(ideaId: string, claims: Claim[], ownerId: string): void;
  listClaims(ideaId: string, ownerId: string): Claim[];
  /** Resolve a stored snapshot; throws when stored content no longer hashes (#762). */
  getSnapshot(hash: string): ContentSnapshot | null;
  putGates(ideaId: string, gates: Gate[], ownerId: string): void;
  listGates(ideaId: string, ownerId: string): Gate[];
  putBrief(brief: Brief, ownerId: string): void;
  /** Write the current row and its history entry in one transaction (#191). */
  putBriefWithVersion(brief: Brief, ownerId: string): number;
  getBriefByIdea(ideaId: string, ownerId: string): Brief | null;
  /** Append a compiled brief as the next version; returns the version number (#191). */
  appendBriefVersion(brief: Brief, ownerId: string): number;
  getBriefVersions(ideaId: string, ownerId: string): { version: number; at: string; brief: Brief }[];
  getBriefVersion(ideaId: string, version: number, ownerId: string): Brief | null;
  putConstraintState(ideaId: string, state: ConstraintState, ownerId: string): void;
  getConstraintState(ideaId: string, ownerId: string): ConstraintState | null;
  /** Every outcome, for the cross-idea prior; ordered by (idea_id, decided_at). */
  listOutcomes(ownerId: string): Outcome[];
  putEdge(edge: MemoryEdge): void;
  appendEvent(type: string, subject: string, ownerId: string, data?: unknown, at?: string): string;
  /**
   * Optional: the append-only log. `reviveIdea` reads the last park event's
   * `from` so it returns the idea to where it was instead of guessing.
   */
  listEvents?(ownerId: string, subject?: string): Array<{ id?: string; type: string; data: unknown }>;
  /**
   * Optional: the stored versions of one idea, oldest first. `reviveIdea` reads
   * the promotion record a parked idea left in its history, because a row that
   * is not `viable`/`briefed` may not carry one (`#158`).
   */
  listIdeaVersions?(id: string, ownerId: string): Idea[];
  /**
   * Run `fn` as one store transaction. Multi-step writes go inside it, and only
   * after the last `await`: a transaction held across an `await` holds the
   * SQLite write lock for the length of the network call (#159).
   */
  transaction<T>(fn: () => T & (T extends PromiseLike<unknown> ? never : T)): T;
  /**
   * Optional: record a follow-up that is due later. A park or a kill schedules
   * one at 30 and one at 90 days through this, so `dueFollowUps(ownerId, now)`
   * has rows the user did not have to type (#203 AC3). The idea must belong to
   * `ownerId` (#776).
   */
  recordFollowUp?(input: {
    ownerId: string;
    id: string;
    idea_id: string;
    due_at: string;
    note: string;
    at?: Date;
  }): unknown;
  /** Optional: record the event for delivery in the same transaction. */
  enqueueOutbox?(
    eventId: string,
    type: string,
    subject: string,
    payload: unknown,
    at?: string,
  ): string;
  listFragments(ownerId: string, limit?: number, cursor?: PageCursor): Fragment[];
  listIdeas(ownerId: string, status?: IdeaStatus, cursor?: PageCursor, limit?: number): Idea[];
  counts(ownerId: string): ApplicationCounts;
}

export interface ListIdeasOptions {
  status?: IdeaStatus;
  limit?: number;
  /** Resume after this row; the server hands over the row its last page ended on. */
  cursor?: PageCursor;
}

export interface ListIdeasView {
  items: Idea[];
}

export interface ApplicationCounts {
  fragments: number;
  ideas: number;
  claims: number;
  gates: number;
  briefs: number;
  constraints: number;
}

export type NotFoundKind =
  | "fragment"
  | "idea"
  | "claim"
  | "assumption"
  | "gate"
  | "brief";

/** A lookup miss at the service boundary; the caller maps it to 404 / exit 2. */
export class ApplicationNotFoundError extends Error {
  readonly kind: NotFoundKind;
  readonly id: string;

  constructor(kind: NotFoundKind, id: string, message?: string) {
    super(message ?? `${kind} not found: ${id}`);
    this.name = "ApplicationNotFoundError";
    this.kind = kind;
    this.id = id;
  }
}

/** An invalid use-case argument; the caller maps it to 400 / exit 1. */
export class ApplicationValidationError extends Error {
  readonly code: string;

  constructor(code: string, message: string) {
    super(message);
    this.name = "ApplicationValidationError";
    this.code = code;
  }
}

/**
 * #203: an outcome verb that cannot be applied is a 409 with the state machine's
 * reason 鈥?never a 500. A model principal is refused with 403, the same rule the
 * suggestion state machine enforces.
 */
export class IdeaOutcomeError extends Error {
  readonly code: "IDEA_INVALID_TRANSITION" | "HUMAN_REQUIRED";
  readonly status: number;

  constructor(
    code: "IDEA_INVALID_TRANSITION" | "HUMAN_REQUIRED",
    message: string,
  ) {
    super(message);
    this.name = "IdeaOutcomeError";
    this.code = code;
    this.status = code === "HUMAN_REQUIRED" ? 403 : 409;
  }
}

export interface IdeaOutcomeOptions {
  reason: string;
  principal: PrincipalRef;
}

/**
 * #26: the outcome of re-reading a claim's sources. `old_hash`/`new_hash` are
 * the snapshot versions before and after, and `previous_status` is what the
 * claim was before the re-check. `changes` is empty when nothing was written.
 */
export interface RecheckClaimSourcesResult {
  claim: Claim;
  changes: SourceChange[];
  verification: ClaimVerification | null;
  previous_status: Claim["status"];
  old_hash: string;
  new_hash: string;
}

export interface ApplicationOptions {
  store: ApplicationStore;
  reconstructor: Reconstructor;
  /** The default pack when a caller or an idea names no other one. */
  vertical: VerticalPack;
  /**
  /**
   * `#165`: every store call is scoped to this principal's owner. Optional so a
   * single-process local install keeps one explicit default instead of an
   * implicit one; the server passes what its request/option seam resolved.
   */
  principal?: Principal;
  /**
   * Every selectable pack, keyed by `id`. `vertical` is always included, so a
   * single-pack deployment keeps working without naming the list twice. An
   * idea resolves its pack from its stored `vertical`, which is what lets one
   * store hold iGEM, research, startup and grant ideas side by side.
   */
  verticals?: VerticalPack[];
  /**
   * The long-lived runtime that carries incubation. Optional: a core without a
   * configured runtime refuses `startIncubation` instead of pretending the job
   * was queued locally.
   */
  runtime?: AgentRuntime;
  /**
   * `#200`: opt-in taste learning. When present, each `keep`/`edit`/`delete`
   * decision leaves one `taste.learned` audit event through the store's own
   * append path; when absent (a plain `createApplication`) the pre-card
   * behaviour is byte-for-byte unchanged, which is what makes the opt-out real.
   */
  taste?: {
    record(input: { idea_id: string; variant: string; signal: TasteSignal }): unknown;
  };
  /** `#782`: optional external-object check; absent keeps the skipped stub. */
  existence?: ExistenceProvider;
  /** Injectable clock so a test can pin every timestamp in one use case. */
  clock?: () => string;
}

/** The schema's `kind` enum, as a runtime set so a caller cannot widen it. */
const FRAGMENT_KINDS = new Set<FragmentKind>(["text", "voice", "image", "link", "sketch"]);

export interface CaptureOptions {
  privacy?: Privacy;
  source?: string;
  at?: string;
  /**
   * The schema has carried five kinds since the beginning; this option is the
   * missing wire (#190). Omitting it keeps `text`, which is what every caller
   * before #190 got.
   */
  kind?: FragmentKind;
  /** Content-addressed blob reference (audio, image, sketch); 64 hex chars. */
  media?: string | null;
  language?: string | null;
}

export interface DevelopOptions {
  teamBsl?: number;
  /**
   * The pack this idea is developed against. Omitted means the application's
   * default pack. An unknown id is refused before anything is written.
   */
  vertical?: string;
  /**
   * Called inside the durable commit, after the idea and its rows are written.
   * A throw rolls the whole commit back (#745). It must be synchronous:
   * `Store.transaction` refuses async callbacks.
   */
  afterWrites?: (result: {
    idea: Idea;
    claims: Claim[];
    gates: Gate[];
    constraint: ConstraintState;
  }) => void;
}

export type GateDecisionInput = "pass" | "fail" | "unknown" | "waive";

export interface DecideAssumptionOptions {
  refute?: boolean;
}

export interface DecideAssumptionsOptions extends DecideAssumptionOptions {
  all: true;
}

export interface DecideGateOptions {
  reason?: string | null;
  /**
   * `#166`: the human approval record that authorises a waiver. The gate engine
   * refuses a waiver without one; the API reads it from `approval_id` and the CLI
   * from `--approval-id`.
   */
  approval_id?: string | null;
  /**
   * `#166`: decide as this principal instead of the application's. Production
   * callers leave it unset — the deployment principal decides — and a test uses
   * it to become an agent without rebuilding the process environment.
   */
  principal?: Pick<Principal, "id" | "kind">;
}

/**
 * `#158`: the two ways an idea may become viable. `gates` rests on the recorded
 * gate results; `waiver` records a human decision, and needs a reason. A caller
 * that omits `mode` asks for the gate path, so a model cannot reach `viable` by
 * leaving a field out.
 */
export interface PromoteIdeaOptions {
  mode?: PromotionMode;
  reason?: string | null;
  actor?: PromotionActor;
}

export interface ConstraintAnswerView {
  idea_id: string;
  variable: string;
  value: unknown;
  state: ConstraintState;
  blocking: string[];
  question: QuestionDefinition | null;
}

export interface ConstraintView {
  idea_id: string;
  state: ConstraintState;
  ready: boolean;
  blocking: string[];
  question: QuestionDefinition | null;
  /**
   * The pack's question definitions, so a caller can count what the loop can
   * still ask (#389). `state.unknowns` alone cannot tell an askable variable
   * from one a `dependsOn` rule never asks, and the envelope's `remaining` is
   * defined as the askable-and-unanswered count.
   */
  questions: QuestionDefinition[];
  /**
   * Outcome-backed priors, one per vertical question. Global across ideas, not
   * this idea's own history: an idea with no realised outcome is not evidence.
   * Attached to the view only; question selection keeps its declared priors.
   */
  priors: QuestionPrior[];
}

/** `#194`: what a person did with one reconstructed variant. */
export type ReconstructionDecision = "accept" | "edit" | "keep" | "delete";

/** Event type per decision; the event names are the card's, not the verbs'. */
const RECONSTRUCTION_EVENT_SUFFIX: Record<ReconstructionDecision, string> = {
  accept: "accepted",
  edit: "edited",
  keep: "kept",
  delete: "deleted",
};

/** #187 AC3: the result of re-checking one idea's ledger without compiling a brief. */
export interface IdeaVerification {
  idea_id: string;
  total: number;
  counts: Record<Claim["status"], number>;
  /** Claims whose status this run changed, with both sides recorded. */
  changed: Array<{ id: string; from: Claim["status"]; to: Claim["status"] }>;
  verifications: ClaimVerification[];
}

/**
 * `#200`: which decisions carry taste. Accepting a variant converts it into the
 * idea, so it is not a preference and the model never learns from it.
 */
const TASTE_SIGNALS: Record<ReconstructionDecision, TasteSignal | undefined> = {
  accept: undefined,
  edit: "edit",
  keep: "keep",
  delete: "delete",
};

export interface IdeaView {
  idea: Idea;
  claims: Claim[];
  gates: Gate[];
  brief: Brief | null;
  constraint: ConstraintState;
  blocking: string[];
  next_question: QuestionDefinition | null;
  /**
   * #503: the reasons `compileBrief` would refuse, projected from the same
   * predicates. Read-only; `compileBrief` remains the authority.
   */
  readiness: IdeaReadiness;
}

export interface Application {
  capture(text: string, options?: CaptureOptions): Fragment;
  develop(fragmentId: string, options?: DevelopOptions): Promise<{
    idea: Idea;
    claims: Claim[];
    gates: Gate[];
    constraint: ConstraintState;
  }>;
  answerConstraint(
    ideaId: string,
    variable: string,
    value: unknown,
    confidence?: number,
  ): ConstraintAnswerView;
  decideAssumption(
    ideaId: string,
    assumptionId: string,
    options?: DecideAssumptionOptions,
  ): Idea;
  decideAssumptions(ideaId: string, options: DecideAssumptionsOptions): Idea;
  decideGate(
    ideaId: string,
    gateId: string,
    status: string,
    options?: DecideGateOptions,
  ): Gate;
  decideGates(
    ideaId: string,
    status: string,
    options?: DecideGateOptions,
  ): Gate[];
  compileBrief(ideaId: string, options?: PromoteIdeaOptions): Promise<Brief>;
  /**
   * Attach one source to a claim and judge it. This is the path that makes
   * `verified` reachable: `develop()` creates claims with no sources, and the
   * verifier deliberately only demotes. A supporting span promotes only when a
   * snapshot hash binds it; a vetoing span demotes to `contradicted`.
   */
  attachClaimSource(
    ideaId: string,
    claimId: string,
    input: AttachSourceInput,
  ): Promise<AttachSourceResult>;
  /** Re-judge a claim over the sources it already holds (#26). */
  rejudgeClaim(ideaId: string, claimId: string): Promise<VerifySourcesResult>;
  /**
   * `#158`: the only use case that writes `viable`. Fails closed on a blocking
   * gate (`NOT_PROMOTABLE`), on a non-human waiver (`HUMAN_REQUIRED`) and on a
   * waiver without a reason (`REASON_REQUIRED`), and appends `idea.promoted`.
   */
  promote(ideaId: string, options?: PromoteIdeaOptions): Idea;
  /**
   * #26: compare a re-fetched source set with the snapshot the claim was
   * verified against. A changed span or snapshot re-verifies and demotes when
   * the verifier no longer supports the claim; the previous version stays
   * readable in the one audit event, and an unchanged set writes nothing.
   */
  recheckClaimSources(
    ideaId: string,
    claimId: string,
    sources: Source[],
  ): Promise<RecheckClaimSourcesResult>;
  /** Append a stored version as the new current brief; history keeps both (#191). */
  undoBrief(ideaId: string, to?: number): { from: number; to: number; version: number };
  /**
   * `#194` AC1: record that a person accepted, edited, kept or deleted one
   * variant of a reconstruction. One call writes exactly one event; the rate is
   * computed later from these events, never incremented here.
   */
  recordReconstructionDecision(
    ideaId: string,
    variant: string,
    decision: ReconstructionDecision,
    options?: { diffSize?: number },
  ): { event_id: string; type: string };
  /**
   * `#714`: record that a weekly digest showed one idea in a digest window. The
   * event is owner-scoped and appends once per `(owner, window, idea)`; a retry
   * returns the existing event. Showing never records a decision.
   */
  recordResurfacingShown(
    ideaId: string,
    digestWindow: string,
  ): ResurfacingEventResult;
  /**
   * `#714`: record a human's accept/ignore decision for one resurfaced idea.
   * The origin must be a human principal, the same discipline the gate decision
   * uses. At most one decision is appended per `(window, idea)`; a repeat of the
   * same decision is idempotent and a conflicting decision is refused.
   */
  recordResurfacingDecision(
    ideaId: string,
    decision: ResurfacingDecision,
    digestWindow: string,
    options?: { principal?: PrincipalRef },
  ): ResurfacingEventResult;
  /**
   * Re-run the deterministic verifier over the idea's claims and persist the
   * result, without compiling a brief or advancing the idea. A CLI caller that
   * only wants the verdict must not have to create a document to get it.
   */
  verifyIdea(ideaId: string): Promise<IdeaVerification>;
  getIdeaView(ideaId: string): IdeaView;
  getBriefView(ideaId: string): Brief | null;
  nextQuestion(ideaId: string): ConstraintView;
  /**
   * Hand one idea to the configured runtime. The only side effect is one
   * `job.scheduled` event after the runtime accepts the job; a rejected
   * `schedule` writes nothing and rejects with the runtime's error.
   */
  parkIdea(ideaId: string, options: IdeaOutcomeOptions): Idea;
  killIdea(ideaId: string, options: IdeaOutcomeOptions): Idea;
  reviveIdea(ideaId: string, options: { principal: PrincipalRef }): Idea;
  startIncubation(ideaId: string): Promise<{ job_id: string; ref: string }>;
  listFragments(limit?: number, cursor?: PageCursor): Fragment[];
  listIdeas(options?: ListIdeasOptions): Idea[];
  counts(): ApplicationCounts;
}

function normalizeSingle(
  question: QuestionDefinition,
  value: unknown,
): unknown {
  if (typeof value === "string") {
    const byValue = question.options.find((o) => String(o.value) === value);
    if (byValue) return byValue.value;
    const byLabel = question.options.find(
      (o) => o.label.toLowerCase() === value.toLowerCase(),
    );
    if (byLabel) return byLabel.value;
  }
  return value;
}

function normalizeBoolean(
  question: QuestionDefinition,
  value: unknown,
): boolean {
  if (typeof value === "boolean") return value;
  if (value === 1 || value === 0) return value === 1;
  if (typeof value === "string") {
    const text = value.trim().toLowerCase();
    if (["true", "yes", "y", "1"].includes(text)) return true;
    if (["false", "no", "n", "0"].includes(text)) return false;
  }
  throw new ConstraintAnswerError(
    question.variable,
    `${question.variable} needs yes or no, got ${JSON.stringify(value)}`,
  );
}

function normalizeNumber(
  question: QuestionDefinition,
  value: unknown,
): number {
  const text = typeof value === "string" ? value.trim() : "";
  const numeric =
    typeof value === "number"
      ? value
      : isDecimalLiteral(text)
        ? Number(text)
        : Number.NaN;
  if (!Number.isFinite(numeric)) {
    throw new ConstraintAnswerError(
      question.variable,
      `${question.variable} needs a finite number, got ${JSON.stringify(value)}`,
    );
  }
  if (question.min !== undefined && numeric < question.min) {
    throw new ConstraintAnswerError(
      question.variable,
      `${question.variable} must be at least ${question.min}`,
    );
  }
  if (question.max !== undefined && numeric > question.max) {
    throw new ConstraintAnswerError(
      question.variable,
      `${question.variable} must be at most ${question.max}`,
    );
  }
  return numeric;
}

function normalizeAnswer(
  question: QuestionDefinition | null,
  value: unknown,
): unknown {
  if (!question) return value;
  const kind = questionKind(question);
  if (kind === "text") return value;
  if (kind === "boolean") return normalizeBoolean(question, value);
  if (kind === "number") return normalizeNumber(question, value);
  if (kind === "multi") {
    const raw = Array.isArray(value)
      ? value
      : typeof value === "string"
        ? value.split(",")
        : [value];
    return raw.map((item) => normalizeSingle(question, item));
  }
  return normalizeSingle(question, value);
}

function formatAnswer(value: unknown): string {
  if (Array.isArray(value)) return value.map(formatAnswer).join(", ");
  if (typeof value === "boolean") return value ? "yes" : "no";
  if (value === null || value === undefined) return "—";
  return String(value);
}

/** How many times `attachClaimSource` re-judges a claim another attach moved. */
const ATTACH_RETRIES = 3;

/**
 * Whether two reads of one claim are the same row for a read-modify-write
 * (`#546`). Sources, status and contradictions are what an attach writes; the
 * verifier's clock does not move them.
 */
function sameClaimState(a: Claim, b: Claim): boolean {
  if (a.status !== b.status) return false;
  if (a.sources.length !== b.sources.length) return false;
  for (let i = 0; i < a.sources.length; i += 1) {
    const left = a.sources[i]!;
    const right = b.sources[i]!;
    if (left.url !== right.url || left.snapshot_hash !== right.snapshot_hash) return false;
  }
  const leftUrls = (a.contradictions ?? []).map((item) => item.url).sort();
  const rightUrls = (b.contradictions ?? []).map((item) => item.url).sort();
  if (leftUrls.length !== rightUrls.length) return false;
  for (let i = 0; i < leftUrls.length; i += 1) {
    if (leftUrls[i] !== rightUrls[i]) return false;
  }
  return true;
}

/**
 * Whether two reads of one idea's claims are the same ledger to write over
 * (`#546`): every row still present, no row added or removed, and each row
 * unchanged in the state a claim write moves.
 */
function sameClaimSet(a: Claim[], b: Claim[]): boolean {
  if (a.length !== b.length) return false;
  const byId = new Map(b.map((claim) => [claim.id, claim]));
  for (const claim of a) {
    const other = byId.get(claim.id);
    if (!other || !sameClaimState(claim, other)) return false;
  }
  return true;
}

function parseGateStatus(status: string): GateStatus {
  if (status === "waive") return "waived";
  if (
    status === "pass" ||
    status === "fail" ||
    status === "unknown" ||
    status === "waived"
  ) {
    return status;
  }
  throw new ApplicationValidationError(
    "INVALID_GATE_STATUS",
    "gate status must be pass, fail, unknown or waive",
  );
}

export function createApplication(options: ApplicationOptions): Application {
  const { store, reconstructor, vertical } = options;
  const principal = options.principal ?? LOCAL_PRINCIPAL;
  const ownerId = principal.ownerId;
  const now = (): string => options.clock?.() ?? new Date().toISOString();

  /**
   * `#158`/ADR 0102: the actor a promotion records when the caller did not name
   * one. It is the deployment principal, never a hardcoded "human": a CLI or
   * server configured as `model`/`service` must not be able to record a human
   * waiver. `deciderOf` maps the principal kind onto the schema's
   * `rule | model | human` enum, the same mapping gate decisions already use.
   */
  const actorOf = (promotionOptions: PromoteIdeaOptions): PromotionActor =>
    promotionOptions.actor ?? {
      kind: deciderOf(principal.kind),
      id: principal.id,
    };

  // A registry is built once from the declared packs. The default pack is
  // always present, so `packFor` cannot return `undefined` for a stored idea
  // that predates the registry or names the default.
  const packs = new Map<string, VerticalPack>();
  packs.set(vertical.id, vertical);
  for (const pack of options.verticals ?? []) packs.set(pack.id, pack);

  function requirePack(id: string): VerticalPack {
    const pack = packs.get(id);
    if (!pack) {
      throw new ApplicationValidationError(
        "UNKNOWN_VERTICAL",
        `unknown vertical: ${id}; known: ${[...packs.keys()].join(", ")}`,
      );
    }
    return pack;
  }

  function packFor(idea: Idea): VerticalPack {
    return packs.get(idea.vertical ?? vertical.id) ?? vertical;
  }

  /** The statuses whose row carries a promotion record (`#158`). */
  function ownsPromotion(status: IdeaStatus): boolean {
    return status === "viable" || status === "briefed";
  }

  /**
   * The last promotion record this idea was promoted with, read from the stored
   * version history: parking drops the field from the head, the version that
   * carried it stays. Restoring that record is not a second promotion path —
   * `transition` still refuses `viable` when the caller supplies nothing.
   */
  function storedPromotion(ideaId: string): Promotion {
    const versions = store.listIdeaVersions?.(ideaId, ownerId) ?? [];
    const record = [...versions]
      .reverse()
      .find((version) => version.promotion !== undefined)?.promotion;
    if (record === undefined) {
      throw new IdeaOutcomeError(
        "IDEA_INVALID_TRANSITION",
        "this idea was parked from a promoted status but its promotion record is not in the history",
      );
    }
    return record;
  }

  function requireHumanPrincipal(principal: PrincipalRef | undefined): PrincipalRef {
    if (!principal || principal.kind !== "human") {
      throw new IdeaOutcomeError(
        "HUMAN_REQUIRED",
        "parking, killing or reviving an idea is a human decision",
      );
    }
    return principal;
  }

  function moveIdeaOutcome(
    idea: Idea,
    to: IdeaStatus,
    eventType: "idea.parked" | "idea.killed" | "idea.revived",
    reason: string | null,
    actor: PrincipalRef,
    at: string,
    restore?: Promotion,
  ): Idea {
    let next: Idea;
    try {
      next = transition(idea, to, at, restore === undefined ? {} : { restore });
    } catch (error) {
      if (error instanceof TransitionError) {
        throw new IdeaOutcomeError("IDEA_INVALID_TRANSITION", error.message);
      }
      throw error;
    }
    store.transaction(() => {
      store.putIdea(next, ownerId);
      store.appendEvent(
        eventType,
        idea.id,
        ownerId,
        {
          from: idea.status,
          to,
          reason,
          principal_id: actor.id,
          principal_kind: actor.kind,
          at,
        },
        at,
      );
      // AC3: the follow-up exists because the idea left the pipeline, not
      // because someone remembered to type `latent followup add`. Both rows are
      // written in the same transaction as the state move.
      scheduleFollowUps(next, to, at);
    });
    return next;
  }

  /**
   * The 30/90-day follow-ups for a parked or killed idea. Ids include the move's
   * timestamp, so parking the same idea twice in two quarters keeps both pairs.
   */
  function scheduleFollowUps(idea: Idea, outcome: IdeaStatus, at: string): void {
    if (!store.recordFollowUp) return;
    const base = new Date(at);
    for (const days of [30, 90] as const) {
      store.recordFollowUp({
        ownerId,
        id: `fu_${idea.id}_${days}_${base.getTime()}`,
        idea_id: idea.id,
        due_at: new Date(base.getTime() + days * 24 * 60 * 60 * 1000).toISOString(),
        note: `${outcome}: revisit in ${days} days`,
        at: base,
      });
    }
  }

  function requireIdea(ideaId: string): Idea {
    const idea = store.getIdea(ideaId, principal.ownerId);
    if (!idea) throw new ApplicationNotFoundError("idea", ideaId);
    return idea;
  }

  function normalizeDigestWindow(value: unknown): string {
    if (typeof value !== "string" || value.trim() === "") {
      throw new ApplicationValidationError(
        "INVALID_DIGEST_WINDOW",
        "digest window must be a non-empty string",
      );
    }
    return value.trim();
  }

  function resurfacingEventsFor(
    idea: Idea,
  ): Array<{ id?: string; type: string; data: unknown }> {
    if (!store.listEvents) {
      throw new ApplicationValidationError(
        "EVENT_LOG_UNAVAILABLE",
        "the store cannot read events, so a resurfacing append cannot be made idempotent",
      );
    }
    return store.listEvents(ownerId, idea.id);
  }

  function existingResurfacingEventId(
    events: Array<{ id?: string; type: string; data: unknown }>,
    type: string,
    stableId: string,
  ): string | null {
    for (const event of events) {
      if (event.type !== type) continue;
      const data = event.data;
      if (data === null || typeof data !== "object") continue;
      if ((data as { stable_id?: unknown }).stable_id !== stableId) continue;
      if (typeof event.id !== "string") {
        throw new ApplicationValidationError(
          "EVENT_ID_UNAVAILABLE",
          "the store returned a matching event without an id",
        );
      }
      return event.id;
    }
    return null;
  }

  function appendResurfacingEvent(
    type: ResurfacingEventType,
    idea: Idea,
    stableId: string,
    digestWindow: string,
    actor: PrincipalRef,
    at: string,
  ): ResurfacingEventResult {
    const events = resurfacingEventsFor(idea);
    const existing = existingResurfacingEventId(events, type, stableId);
    if (existing !== null) {
      return { event_id: existing, type, stable_id: stableId };
    }
    if (type !== "resurface.shown") {
      for (const decisionType of Object.values(RESURFACING_DECISION_EVENTS)) {
        if (existingResurfacingEventId(events, decisionType, stableId) !== null) {
          throw new ApplicationValidationError(
            "RESURFACE_ALREADY_DECIDED",
            `idea ${idea.id} is already decided for digest window ${digestWindow}; one decision per (window, idea)`,
          );
        }
      }
    }
    const data: ResurfacingEventData = {
      owner_id: ownerId,
      idea_id: idea.id,
      digest_window: digestWindow,
      stable_id: stableId,
      principal_id: actor.id,
      principal_kind: actor.kind,
    };
    const eventId = store.appendEvent(type, idea.id, ownerId, data, at);
    return { event_id: eventId, type, stable_id: stableId };
  }

  function requireClaim(idea: Idea, claimId: string): Claim {
    const claim = store.listClaims(idea.id, principal.ownerId).find((item) => item.id === claimId);
    if (!claim) throw new ApplicationNotFoundError("claim", claimId);
    return claim;
  }

  function constraintFor(idea: Idea, at: string): ConstraintState {
    const pack = packFor(idea);
    return (
      store.getConstraintState(idea.id, principal.ownerId) ??
      createConstraintState(idea.vertical ?? pack.id, pack.questions, at)
    );
  }

  /**
   * One verification path for a brief and for a bare `verify`: the same
   * demote-only verifier, the same write-back eligibility check. A caller that
   * only wants the verdict must not be able to run a different check.
   *
   * The rows the verifier judged are returned with the report: the verifier is
   * awaited between that read and the caller's write, so a caller that writes
   * the result back has to compare the ledger against what it actually judged
   * (`#546`), not against a read taken before the await.
   */
  async function verifiedClaims(idea: Idea, at: string, existence?: ExistenceProvider) {
    const rows = store.listClaims(idea.id, principal.ownerId);
    const report = await verifyEvidence(rows, {
      verifier: new DeterministicClaimVerifier(), ...(existence ? { existence } : {}),
      now: at,
    });
    const ledgerIssues = validateLedger(report.claims);
    if (ledgerIssues.length > 0) {
      throw new BriefValidationError(
        ledgerIssues.map((issue) => `${issue.code}: ${issue.message}`),
      );
    }
    return { report, rows };
  }

  function applyAssumptionDecision(
    idea: Idea,
    all: boolean,
    target: string | undefined,
    refute: boolean,
    at: string,
  ): Idea {
    if (!all) {
      if (!target) {
        throw new ApplicationValidationError(
          "INVALID_ASSUMPTION_TARGET",
          "missing assumption id",
        );
      }
      if (!idea.assumptions.some((a) => a.id === target)) {
        throw new ApplicationNotFoundError("assumption", target);
      }
    }
    const status = refute ? "refuted" : "confirmed";
    const updated: Idea = {
      ...idea,
      assumptions: idea.assumptions.map((a) =>
        all || a.id === target ? { ...a, status, decided_by: "human" } : a,
      ),
      updated_at: at,
      version: idea.version + 1,
    };
    store.putIdea(updated, principal.ownerId);
    store.appendEvent(
      "assumption.decided",
      idea.id,
      principal.ownerId, all
        ? { all: true, status, decided_by: "human" }
        : { assumption_id: target, status, decided_by: "human" },
      at,
    );
    return updated;
  }

  return {
    capture(text: string, captureOptions: CaptureOptions = {}): Fragment {
      const content = text.trim();
      if (!content) {
        throw new ApplicationValidationError(
          "INVALID_FRAGMENT",
          "content is required",
        );
      }
      const at = captureOptions.at ?? now();
      const kind = captureOptions.kind ?? "text";
      if (!FRAGMENT_KINDS.has(kind)) {
        throw new ApplicationValidationError(
          "INVALID_KIND",
          `kind must be one of ${[...FRAGMENT_KINDS].join(", ")}, got ${JSON.stringify(kind)}`,
        );
      }
      // #190: `media` is a content-addressed reference, and the schema cannot
      // say so (it would be a schema change). The route checks it too; this
      // is the boundary every caller crosses.
      if (
        captureOptions.media !== undefined &&
        captureOptions.media !== null &&
        !/^[0-9a-f]{64}$/.test(captureOptions.media)
      ) {
        throw new ApplicationValidationError(
          "INVALID_MEDIA",
          `media must be a lowercase hex sha256 (64 characters), got ${JSON.stringify(captureOptions.media)}`,
        );
      }
      const fragment: Fragment = {
        id: newId("frg"),
        captured_at: at,
        kind,
        content,
        privacy: captureOptions.privacy ?? "private",
        source: captureOptions.source ?? "cli",
        schema_version: "1.0.0",
        ...(captureOptions.media === undefined ? {} : { media: captureOptions.media }),
        ...(captureOptions.language === undefined
          ? {}
          : { language: captureOptions.language }),
      };
      store.putFragment(fragment, principal.ownerId);
      store.appendEvent(
        "fragment.captured",
        fragment.id,
        principal.ownerId, { kind: fragment.kind },
        at,
      );
      return fragment;
    },

    async develop(fragmentId: string, developOptions: DevelopOptions = {}) {
      const fragment = store.getFragment(fragmentId, principal.ownerId);
      if (!fragment) throw new ApplicationNotFoundError("fragment", fragmentId);
      const pack =
        developOptions.vertical === undefined
          ? vertical
          : requirePack(developOptions.vertical);
      const at = now();
      let result;
      try {
        result = await developIdea({
          fragment,
          vertical: pack,
          reconstructor,
          team_bsl: developOptions.teamBsl,
          now: at,
        });
      } catch (error) {
        if (error instanceof BiosafetyError) {
          store.appendEvent(
            "biosafety.refused",
            fragment.id,
            principal.ownerId, { category: error.verdict.category, bsl: error.verdict.bsl },
            at,
          );
        }
        throw error;
      }
      // Only the write block: the reconstructor above already awaited.
      store.transaction(() => {
        store.putIdea(result.idea, principal.ownerId);
        store.putClaims(result.idea.id, result.claims, principal.ownerId);
        store.putGates(result.idea.id, result.gates, principal.ownerId);
        store.putConstraintState(result.idea.id, result.constraint, principal.ownerId);
        for (const edge of developEdges({
          idea: result.idea,
          fragmentId: fragment.id,
          now: at,
        })) {
          store.putEdge(edge);
        }
        // One object feeds the audit row and the delivery row: a consumer that
        // ships from the outbox must send what the event records (#159 review).
        const data = { fragment_id: fragment.id, gates: result.gates.length };
        const eventId = store.appendEvent(
          "idea.developed",
          result.idea.id,
          principal.ownerId, data,
          at,
        );
        store.enqueueOutbox?.(
          eventId,
          "idea.developed",
          result.idea.id,
          data,
          at,
        );
        // `#194` AC2: the denominator of every rate is a showing, written where the
        // variants are handed to a person. It rides the same transaction as the
        // idea, so an idea without a `shown` event cannot exist.
        if (result.idea.hypotheses.length > 0) {
          store.appendEvent(
            "reconstruction.shown",
            result.idea.id,
            principal.ownerId, {
              idea_id: result.idea.id,
              variants: result.idea.hypotheses.map((h) => h.variant),
            },
            at,
          );
        }
        // `#745`: the caller's post-write hook (idempotency completion) is part
        // of this commit; a throw rolls every row above back.
        return developOptions.afterWrites?.(result);
      });
      return result;
    },

    answerConstraint(
      ideaId: string,
      variable: string,
      value: unknown,
      confidence = 1,
    ): ConstraintAnswerView {
      const idea = requireIdea(ideaId);
      if (confidence < 0 || confidence > 1) {
        throw new ApplicationValidationError(
          "INVALID_CONFIDENCE",
          "confidence must be between 0 and 1",
        );
      }
      const at = now();
      const state = constraintFor(idea, at);
      const pack = packFor(idea);
      const question = findQuestion(pack.questions, variable);
      if (!question) {
        throw new ApplicationValidationError(
          "UNKNOWN_VARIABLE",
          `${variable} is not a question in the ${pack.id} pack`,
        );
      }
      const normalized = normalizeAnswer(question, value);
      const updated = applyConstraintAnswer(
        state,
        pack.questions,
        variable,
        normalized,
        confidence,
      );
      store.putConstraintState(idea.id, updated, principal.ownerId);
      store.appendEvent(
        "constraint.answered",
        idea.id,
        principal.ownerId, { variable },
        at,
      );
      return {
        idea_id: idea.id,
        variable,
        value: normalized,
        state: updated,
        blocking: blockingQuestions(updated, pack.questions).map(
          (q) => q.variable,
        ),
        question: selectNextQuestion(updated, pack.questions),
      };
    },

    decideAssumption(
      ideaId: string,
      assumptionId: string,
      decideOptions: DecideAssumptionOptions = {},
    ): Idea {
      return applyAssumptionDecision(
        requireIdea(ideaId),
        false,
        assumptionId,
        decideOptions.refute === true,
        now(),
      );
    },

    decideAssumptions(
      ideaId: string,
      decideOptions: DecideAssumptionsOptions,
    ): Idea {
      if (decideOptions.all !== true) {
        throw new ApplicationValidationError(
          "INVALID_ASSUMPTION_TARGET",
          "--all is required to decide every assumption",
        );
      }
      return applyAssumptionDecision(
        requireIdea(ideaId),
        true,
        undefined,
        decideOptions.refute === true,
        now(),
      );
    },

    parkIdea(ideaId: string, parkOptions: IdeaOutcomeOptions): Idea {
      const idea = requireIdea(ideaId);
      const principal = requireHumanPrincipal(parkOptions.principal);
      return moveIdeaOutcome(
        idea,
        "parked",
        "idea.parked",
        parkOptions.reason,
        principal,
        now(),
      );
    },

    killIdea(ideaId: string, killOptions: IdeaOutcomeOptions): Idea {
      const idea = requireIdea(ideaId);
      const principal = requireHumanPrincipal(killOptions.principal);
      return moveIdeaOutcome(
        idea,
        "killed",
        "idea.killed",
        killOptions.reason,
        principal,
        now(),
      );
    },

    reviveIdea(ideaId: string, reviveOptions: { principal: PrincipalRef }): Idea {
      const idea = requireIdea(ideaId);
      const principal = requireHumanPrincipal(reviveOptions.principal);
      if (idea.status !== "parked") {
        throw new IdeaOutcomeError(
          "IDEA_INVALID_TRANSITION",
          `cannot revive a ${idea.status} idea`,
        );
      }
      // A1: the previous state comes from the last park event, so `revive`
      // returns the idea to where it was instead of guessing "developed".
      const events = store.listEvents?.(ownerId, idea.id);
      if (!events) {
        throw new IdeaOutcomeError(
          "IDEA_INVALID_TRANSITION",
          "the store cannot report where this idea was parked",
        );
      }
      const parked = events
        .filter((event) => event.type === "idea.parked")
        .at(-1);
      const previous = (parked?.data as { from?: unknown } | undefined)?.from;
      if (typeof previous !== "string") {
        throw new IdeaOutcomeError(
          "IDEA_INVALID_TRANSITION",
          "no park event records where this idea came from",
        );
      }
      // A row that is neither `viable` nor `briefed` may not carry a promotion
      // record, so parking dropped it from the head. The version that carried
      // it is still in the history: revive restores that exact record instead
      // of inventing gate evidence, and `transition` refuses `viable` without it.
      const restore = ownsPromotion(previous as IdeaStatus)
        ? storedPromotion(idea.id)
        : undefined;
      return moveIdeaOutcome(
        idea,
        previous as IdeaStatus,
        "idea.revived",
        null,
        principal,
        now(),
        restore,
      );
    },

    decideGate(
      ideaId: string,
      gateId: string,
      status: string,
      decideOptions: DecideGateOptions = {},
    ): Gate {
      const idea = requireIdea(ideaId);
      const gates = store.listGates(idea.id, principal.ownerId);
      const gate = gates.find((g) => g.id === gateId);
      if (!gate) throw new ApplicationNotFoundError("gate", gateId);
      const actor = decideOptions.principal ?? principal;
      const approvalId = decideOptions.approval_id ?? null;
      const decided = applyGateDecision(
        gate,
        parseGateStatus(status),
        { principal: actor, approval_id: approvalId },
        decideOptions.reason ?? null,
        now(),
      );
      store.transaction(() => {
        store.putGates(
          idea.id,
          gates.map((g) => (g.id === gateId ? decided : g)), principal.ownerId,
        );
        const at = now();
        const data = {
          gate_id: gateId,
          status: decided.status,
          decided_by: decided.decided_by,
          principal_id: actor.id,
          principal_kind: actor.kind,
          approval_id: approvalId,
          reason: decided.reason ?? null,
        };
        const eventId = store.appendEvent("gate.decided", idea.id, principal.ownerId, data, at);
        store.enqueueOutbox?.(eventId, "gate.decided", idea.id, data, at);
      });
      return decided;
    },

    decideGates(
      ideaId: string,
      status: string,
      decideOptions: DecideGateOptions = {},
    ): Gate[] {
      const idea = requireIdea(ideaId);
      const decidedStatus = parseGateStatus(status);
      const reason = decideOptions.reason ?? null;
      const actor = decideOptions.principal ?? principal;
      const approvalId = decideOptions.approval_id ?? null;
      const evidence = { principal: actor, approval_id: approvalId };
      const gates = store
        .listGates(idea.id, principal.ownerId)
        .map((gate) =>
          applyGateDecision(gate, decidedStatus, evidence, reason, now()),
        );
      // The bulk sibling of `decideGate` writes the same gate rows and appends
      // the same event type, so it takes the same transaction and enqueues the
      // same delivery row. Leaving it out would keep the half-written hazard on
      // the public bulk path (#159 review).
      store.transaction(() => {
        store.putGates(idea.id, gates, principal.ownerId);
        const at = now();
        const data = {
          all: true,
          status: decidedStatus,
          decided_by: deciderOf(actor.kind),
          principal_id: actor.id,
          principal_kind: actor.kind,
          approval_id: approvalId,
          reason,
        };
        const eventId = store.appendEvent("gate.decided", idea.id, principal.ownerId, data, at);
        store.enqueueOutbox?.(eventId, "gate.decided", idea.id, data, at);
      });
      return gates;
    },

    async startIncubation(
      ideaId: string,
    ): Promise<{ job_id: string; ref: string }> {
      requireIdea(ideaId);
      const runtime = options.runtime;
      if (!runtime) {
        throw new ApplicationValidationError(
          "RUNTIME_UNAVAILABLE",
          "no agent runtime is configured; incubation was not scheduled",
        );
      }
      const at = now();
      const jobId = newId("job");
      const { ref } = await runtime.schedule({
        id: jobId,
        kind: "incubate",
        payload: { seed: { type: "idea", id: ideaId }, since: at },
      });
      store.appendEvent("job.scheduled", ideaId, principal.ownerId, { job_id: jobId, ref }, at);
      return { job_id: jobId, ref };
    },

    async attachClaimSource(
      ideaId: string,
      claimId: string,
      input: AttachSourceInput,
    ): Promise<AttachSourceResult> {
      const idea = requireIdea(ideaId);
      const at = now();
      // `#546`: the read below cannot be the row this call writes. The verifier is
      // awaited between them -- holding a SQLite write across an await would block
      // every other writer (see ApplicationStore) -- so two attaches that overlap
      // in that window both judge the same snapshot and the second `putClaims`
      // overwrites the first. The re-check inside the transaction turns that into
      // a retry: a claim that moved while the verifier ran is judged again instead
      // of being clobbered. A veto is the case that matters: dropping it left the
      // claim `verified` with the vetoing source's event pointing at a row that no
      // longer held it.
      let claimed = requireClaim(idea, claimId);
      for (let attempt = 0; ; attempt += 1) {
        const claim = claimed;
        const result = await attachSourceToClaim(claim, input, {
          verifier: new DeterministicClaimVerifier(),
        });
        let conflict = false;
        store.transaction(() => {
          if (!sameClaimState(requireClaim(idea, claimId), claim)) {
            conflict = true;
            return;
          }
          store.putClaims(idea.id, [result.claim], principal.ownerId);
          const added = store.appendEvent(
            "claim.source_added",
            idea.id,
            principal.ownerId,
            {
              claim_id: claim.id,
              ...sourceEventPayload(result.source, result.verification),
            },
            at,
          );
          store.enqueueOutbox?.(added, "claim.source_added", idea.id, {
            claim_id: claim.id,
          }, at);
          if (result.promotion.status !== claim.status) {
            const type = `claim.${result.promotion.outcome}`;
            const changed = store.appendEvent(
              type,
              idea.id,
              principal.ownerId,
              {
                claim_id: claim.id,
                from: claim.status,
                to: result.claim.status,
                reason: result.promotion.reason,
              },
              at,
            );
            store.enqueueOutbox?.(changed, type, idea.id, {
              claim_id: claim.id,
            }, at);
          }
        });
        if (!conflict) return result;
        if (attempt >= ATTACH_RETRIES) {
          throw new ApplicationValidationError(
            "CLAIM_BUSY",
            `claim ${claimId} changed ${attempt + 1} times while a source was verified; retry`,
          );
        }
        claimed = requireClaim(idea, claimId);
      }
    },
    async rejudgeClaim(
      ideaId: string,
      claimId: string,
    ): Promise<VerifySourcesResult> {
      const idea = requireIdea(ideaId);
      const at = now();
      // `#546`: the same compare-and-retry as `attachClaimSource`, because it is
      // the same lost update through the other door -- a re-judge that read a
      // claim, awaited the verifier and then wrote dropped a source attached in
      // that window.
      let claimed = requireClaim(idea, claimId);
      for (let attempt = 0; ; attempt += 1) {
        const claim = claimed;
        const result = await verifySourcesOfClaim(claim, {
          verifier: new DeterministicClaimVerifier(),
        });
        let conflict = false;
        store.transaction(() => {
          if (!sameClaimState(requireClaim(idea, claimId), claim)) {
            conflict = true;
            return;
          }
          if (result.promotion.status === claim.status) return;
          store.putClaims(idea.id, [result.claim], principal.ownerId);
          const type = `claim.${result.promotion.outcome}`;
          const changed = store.appendEvent(
            type,
            idea.id,
            principal.ownerId,
            {
              claim_id: claim.id,
              from: claim.status,
              to: result.claim.status,
              reason: result.promotion.reason,
            },
            at,
          );
          store.enqueueOutbox?.(changed, type, idea.id, {
            claim_id: claim.id,
          }, at);
        });
        if (!conflict) return result;
        if (attempt >= ATTACH_RETRIES) {
          throw new ApplicationValidationError(
            "CLAIM_BUSY",
            `claim ${claimId} changed ${attempt + 1} times while it was re-judged; retry`,
          );
        }
        claimed = requireClaim(idea, claimId);
      }
    },

    async recheckClaimSources(
      ideaId: string,
      claimId: string,
      sources: Source[],
    ): Promise<RecheckClaimSourcesResult> {
      const idea = requireIdea(ideaId);
      const at = now();
      // `#546`: this was the fourth claim write and it had the same window as
      // the other three -- read the row, await the verifier, write a claim
      // computed from the pre-await read. Two writers that overlapped lost one
      // of the two verdicts, silently. The write is now guarded by
      // `sameClaimState` inside the transaction and retried, like
      // `attachClaimSource` and `rejudgeClaim`.
      //
      // A retry cannot simply re-apply the caller's set: that set is a re-fetch
      // of the URLs the caller knew, so it says nothing about a URL attached
      // while the verifier ran. Those are carried into the re-judge instead of
      // being written away; a URL the caller did read and dropped stays dropped.
      const baseline = requireClaim(idea, claimId);
      const callerUrls = new Set(sources.map((source) => source.url));
      const baselineUrls = new Set(baseline.sources.map((source) => source.url));
      let claimed = baseline;
      for (let attempt = 0; ; attempt += 1) {
        const claim = claimed;
        const carried = claim.sources.filter(
          (source) => !callerUrls.has(source.url) && !baselineUrls.has(source.url),
        );
        const applied = [...sources, ...carried];
        const previous = {
          ...snapshotClaim(claim, at),
          // The snapshot kept for a reader is dated when the claim reached the
          // state being replaced, not when it was re-checked.
          created_at: claim.verified_at ?? at,
        };
        const currentClaim: Claim = { ...claim, sources: applied };
        const current = snapshotClaim(currentClaim, at);
        if (current.version === previous.version) {
          return {
            claim,
            changes: [],
            verification: null,
            previous_status: claim.status,
            old_hash: previous.version,
            new_hash: current.version,
          };
        }
        // The verifier is awaited before the write, for the same reason the
        // attach path does: a held SQLite write across an await blocks every
        // writer. The source set is the caller's re-fetch, not a second fetch.
        const result = await reverifyClaim(
          currentClaim,
          previous,
          new DeterministicClaimVerifier({ now: () => at }),
        );
        const updated = result.claim;
        const type =
          updated.status === claim.status ? "claim.reverified" : "claim.demoted";
        let conflict = false;
        store.transaction(() => {
          if (!sameClaimState(requireClaim(idea, claimId), claim)) {
            conflict = true;
            return;
          }
          store.putClaims(idea.id, [updated], principal.ownerId);
          const event = store.appendEvent(
            type,
            idea.id,
            principal.ownerId,
            {
              claim_id: claim.id,
              old_hash: previous.version,
              new_hash: current.version,
              previous_status: claim.status,
              status: updated.status,
              // The old snapshot is the previous version a reader can inspect
              // after the row was overwritten; the hash alone cannot be read.
              previous: { status: claim.status, ...previous },
              current: { status: updated.status, ...current },
              changes: result.changes,
            },
            at,
          );
          store.enqueueOutbox?.(
            event,
            type,
            idea.id,
            { claim_id: claim.id },
            at,
          );
        });
        if (!conflict) {
          return {
            claim: updated,
            changes: result.changes,
            verification: result.verification,
            previous_status: claim.status,
            old_hash: previous.version,
            new_hash: current.version,
          };
        }
        if (attempt >= ATTACH_RETRIES) {
          throw new ApplicationValidationError(
            "CLAIM_BUSY",
            `claim ${claimId} changed ${attempt + 1} times while its sources were re-checked; retry`,
          );
        }
        claimed = requireClaim(idea, claimId);
      }
    },

    async compileBrief(
      ideaId: string,
      promotionOptions: PromoteIdeaOptions = {},
    ): Promise<Brief> {
      const idea = requireIdea(ideaId);
      const at = now();
      // ADR 0102, migration boundary: a row written before `#158` is readable
      // but carries no promotion record. Compiling it would write the row back,
      // and the schema refuses a viable/briefed row without a promotion, so the
      // refusal is named here instead of surfacing as a store schema error. An
      // operator cannot re-promote it either (`viable` has no edge back to
      // `verifying`); such a row is read-only until it is rewritten out of band.
      if (
        (idea.status === "viable" || idea.status === "briefed") &&
        idea.promotion === undefined
      ) {
        throw new PromotionError(
          "PROMOTION_REQUIRED",
          `Idea ${idea.id} is ${idea.status} without a promotion record (it predates #158); ` +
            "it cannot be compiled or re-promoted and has to be migrated out of band.",
        );
      }
      // Verification is not caller-switchable: a brief is only built from claims
      // the deterministic verifier has just seen. It is offline and takes
      // milliseconds, and AGENTS.md rule 2 makes `verified` a property of the
      // evidence, not of a flag. `verifiedClaims` also refuses a legacy row the
      // schema would reject (ADR 0037) with the compiler's typed error, so the
      // route answers 422 and the CLI exits 3 instead of a 500.
      const { report } = await verifiedClaims(idea, at, options.existence);
      const claims = report.claims;
      // The verifier above already awaited; everything from here is sync and
      // one transaction, so a throw at any write leaves no half-compiled brief.
      return store.transaction(() => {
        store.putClaims(idea.id, claims, principal.ownerId);
        const verifiedEvent = store.appendEvent(
          "claims.verified",
          idea.id,
          principal.ownerId, { claims: claims.length },
          at,
        );
        store.enqueueOutbox?.(
          verifiedEvent,
          "claims.verified",
          idea.id,
          { claims: claims.length },
          at,
        );
        const gates = store.listGates(idea.id, principal.ownerId);

        const pack = packFor(idea);
        const storedConstraint = store.getConstraintState(idea.id, principal.ownerId);
        const constraint = storedConstraint ?? constraintFor(idea, at);
        // A row stored before the interview existed has no constraint state.
        // Refusing it for questions nobody was asked would make old data
        // uncompilable; the brief says the interview is missing instead.
        if (storedConstraint) {
          const blocking = blockingQuestions(storedConstraint, pack.questions);
          if (blocking.length > 0) {
            throw new ConstraintError(blocking.map((q) => q.variable));
          }
        }

        let next = idea;
        if (next.status === "developed") next = transition(next, "verifying", at);
        // `#158`: `viable` has exactly one writer. Compiling a brief promotes
        // through the same entry point the route and the CLI call, so the gate
        // evidence is recorded here too instead of appearing as a bare status.
        if (next.status === "verifying") {
          next = applyPromotion(next, gates, actorOf(promotionOptions), {
            mode: promotionOptions.mode,
            reason: promotionOptions.reason,
            now: at,
          });
        }
        if (next.status === "viable") next = transition(next, "briefed", at);

        // The interview answers are part of the record. A brief that omits them
        // makes the reader ask a question the person already answered, and the
        // reader cannot tell an unanswered gap from an answered one (#512).
        const answeredVariables = new Set(
          storedConstraint ? Object.keys(constraint.variables) : [],
        );
        const interviewMissing = storedConstraint === null;
        const answered = pack.questions.filter((question) =>
          answeredVariables.has(question.variable),
        );
        const unanswered = storedConstraint
          ? pack.questions
              .filter(
                (question) =>
                  !answeredVariables.has(question.variable) &&
                  questionApplies(question, storedConstraint),
              )
              // A blocking prompt is more useful as a next step than a
              // non-blocking one, so the compiler's three-step slice sees the
              // questions that can actually unblock the brief first.
              .sort(
                (left, right) =>
                  Number(right.blocking === true) - Number(left.blocking === true),
              )
              .map((question) => question.prompt)
          : [];
        const sections: BriefExtraSection[] = [];
        if (interviewMissing) {
          sections.push({
            title: "Interview",
            text: "No constraint state is stored for this idea. Its questions were never asked, so this brief is a reconstruction, not a confirmed plan.",
          });
        }
        if (answered.length > 0) {
          sections.push({
            title: "Answers",
            text: answered
              .map((question) => {
                const value = constraint.variables[question.variable]?.value;
                return `- ${question.prompt} — ${formatAnswer(value)}`;
              })
              .join("\n"),
          });
        }
        if (pack.rules) {
          sections.push({
            title: "Vertical rules",
            text: `${pack.name} · ${pack.rules.version} · checked ${pack.rules.checked_at}`,
          });
        }
        const answeredOpenQuestions = new Set(answeredVariables);
        const openQuestions = (next.open_questions ?? []).filter(
          (question) =>
            question.variable === null ||
            question.variable === undefined ||
            !answeredOpenQuestions.has(question.variable),
        );

        const brief = compileBriefDocument({
          idea: { ...next, open_questions: openQuestions },
          claims,
          gates,
          unknowns: interviewMissing
            ? ["The interview for this idea was never recorded."]
            : unanswered,
          nextSteps: interviewMissing
            ? ["Run the interview and compile the brief again."]
            : unanswered,
          sections,
          now: at,
          // Ignore claims with no external source so an empty query stays skipped.
          ...(options.existence
            ? { validators: { existence: existenceValidator([...report.existence.values()].filter((check) => check.results.length > 0)) } }
            : {}),
          resolveSnapshot: (hash) => store.getSnapshot(hash),
        });
        const saved: Idea = { ...next, brief_ref: brief.id };
        // #191: the current row is what every reader sees; the version row is
        // what makes a recompile reversible. One store method writes both inside
        // one transaction, so a crash cannot leave the current document without
        // its history entry.
        const version = store.putBriefWithVersion(brief, principal.ownerId);
        store.putIdea(saved, principal.ownerId);
        const eventId = store.appendEvent(
          "brief.compiled",
          idea.id,
          principal.ownerId, { brief_id: brief.id, version },
          at,
        );
        store.enqueueOutbox?.(
          eventId,
          "brief.compiled",
          idea.id,
          { brief_id: brief.id, version },
          at,
        );
        return brief;
      });
    },

    promote(ideaId: string, options: PromoteIdeaOptions = {}): Idea {
      const idea = requireIdea(ideaId);
      const at = now();
      const gates = store.listGates(idea.id, ownerId);
      // A developed idea has not been put under verification yet. The gate
      // refusal is the interesting answer, so the use case walks the one legal
      // step first instead of failing as an illegal transition and hiding which
      // gate blocked it. The assumption check on `verifying` still runs.
      const current =
        idea.status === "developed" ? transition(idea, "verifying", at) : idea;
      const next = applyPromotion(current, gates, actorOf(options), {
        mode: options.mode,
        reason: options.reason,
        now: at,
      });
      // One event per promotion: `history` reconstructs who moved the idea and
      // on which gates, and a second row for the same move would read as two.
      return store.transaction(() => {
        store.putIdea(next, ownerId);
        store.appendEvent(
          "idea.promoted",
          idea.id,
          ownerId,
          {
            gate_ids: next.promotion?.gate_ids ?? [],
            mode: next.promotion?.mode ?? "gates",
            actor_kind: actorOf(options).kind,
            version: next.version,
          },
          at,
        );
        return next;
      });
    },

    /**
     * `#191` AC3: undo to a stored version by appending it as a new version.
     *
     * History never gets shorter: the target body becomes version `n+1`, and
     * `getBriefByIdea` reads the latest version, so that appended body is what a
     * reader sees. "Undo" is therefore reversible too (undo the undo). `--to`
     * defaults to the version before the current one, which is what "undo the
     * last compile" means to a person. `--to <current>` is refused with
     * `BRIEF_VERSION_CURRENT`: appending the same body as `n+1` would grow the
     * history without changing what a reader sees.
     */
    /**
     * `#194`: one explicit decision, one event.
     *
     * The variant must be one of the idea's hypotheses: an event naming any other
     * variant would enter the denominator of nothing and the numerator of a rate.
     * `diff_size` is only meaningful for an edit and is refused elsewhere rather
     * than stored and ignored.
     */
    recordReconstructionDecision(
      ideaId: string,
      variant: string,
      decision: ReconstructionDecision,
      decisionOptions: { diffSize?: number } = {},
    ): { event_id: string; type: string } {
      const idea = requireIdea(ideaId);
      const known = idea.hypotheses.some((h) => h.variant === variant);
      if (!known) {
        throw new ApplicationValidationError(
          "UNKNOWN_VARIANT",
          `variant "${variant}" is not one of ${idea.id}'s hypotheses`,
        );
      }
      if (decisionOptions.diffSize !== undefined) {
        if (decision !== "edit") {
          throw new ApplicationValidationError(
            "DIFF_SIZE_REQUIRES_EDIT",
            "diff_size is only recorded for an edit",
          );
        }
        if (!Number.isInteger(decisionOptions.diffSize) || decisionOptions.diffSize < 0) {
          throw new ApplicationValidationError(
            "INVALID_DIFF_SIZE",
            "diff_size must be a non-negative integer",
          );
        }
      }
      const at = now();
      const type = `reconstruction.${RECONSTRUCTION_EVENT_SUFFIX[decision]}`;
      const data: Record<string, unknown> = {
        reconstruction_id: `${idea.id}#${variant}`,
        idea_id: idea.id,
        variant,
        at,
      };
      if (decisionOptions.diffSize !== undefined) data.diff_size = decisionOptions.diffSize;
      const eventId = store.appendEvent(type, idea.id, principal.ownerId, data, at);
      // `#200`: the decision event is the sample. The hook runs after it so the
      // model recomputes from a store that already holds this row; a model that
      // is off answers `learned: false` and writes nothing.
      const signal = TASTE_SIGNALS[decision];
      if (signal !== undefined) options.taste?.record({ idea_id: idea.id, variant, signal });
      return { event_id: eventId, type };
    },

    recordResurfacingShown(
      ideaId: string,
      digestWindow: string,
    ): ResurfacingEventResult {
      const window = normalizeDigestWindow(digestWindow);
      const idea = requireIdea(ideaId);
      const stableId = resurfacingStableId(ownerId, window, idea.id);
      return store.transaction(() =>
        appendResurfacingEvent(
          "resurface.shown",
          idea,
          stableId,
          window,
          principal,
          now(),
        ),
      );
    },

    recordResurfacingDecision(
      ideaId: string,
      decision: ResurfacingDecision,
      digestWindow: string,
      decisionOptions: { principal?: PrincipalRef } = {},
    ): ResurfacingEventResult {
      const window = normalizeDigestWindow(digestWindow);
      const type = Object.hasOwn(RESURFACING_DECISION_EVENTS, decision)
        ? RESURFACING_DECISION_EVENTS[decision]
        : undefined;
      if (type === undefined) {
        throw new ApplicationValidationError(
          "UNKNOWN_RESURFACE_DECISION",
          `unknown resurfacing decision: ${String(decision)}; expected accepted or ignored`,
        );
      }
      const actor = decisionOptions.principal ?? principal;
      if (actor.kind !== "human") {
        throw new ApplicationValidationError(
          "HUMAN_REQUIRED",
          "a resurfacing decision is a human decision",
        );
      }
      const idea = requireIdea(ideaId);
      const stableId = resurfacingStableId(ownerId, window, idea.id);
      return store.transaction(() =>
        appendResurfacingEvent(type, idea, stableId, window, actor, now()),
      );
    },

    undoBrief(ideaId: string, to?: number): { from: number; to: number; version: number } {
      requireIdea(ideaId);
      const versions = store.getBriefVersions(ideaId, principal.ownerId);
      if (versions.length === 0) {
        throw new ApplicationValidationError(
          "BRIEF_NOT_COMPILED",
          `idea ${ideaId} has no compiled brief to undo`,
        );
      }
      const current = versions[versions.length - 1]!;
      const target = to ?? current.version - 1;
      if (target === current.version) {
        throw new ApplicationValidationError(
          "BRIEF_VERSION_CURRENT",
          `version ${target} is already current; undo targets an earlier version`,
        );
      }
      if (!Number.isInteger(target) || target < 1 || target > current.version) {
        throw new ApplicationValidationError(
          "BRIEF_VERSION_UNKNOWN",
          `version ${target} does not exist; the history has 1..${current.version}`,
        );
      }
      const body = store.getBriefVersion(ideaId, target, principal.ownerId);
      if (body === null) {
        throw new ApplicationValidationError(
          "BRIEF_VERSION_UNKNOWN",
          `version ${target} does not exist; the history has 1..${current.version}`,
        );
      }
      const at = now();
      let appended = 0;
      store.transaction(() => {
        appended = store.appendBriefVersion(body, principal.ownerId);
        store.appendEvent("brief.undone", ideaId, principal.ownerId, { from: current.version, to: target }, at);
      });
      return { from: current.version, to: target, version: appended };
    },

    async verifyIdea(ideaId: string): Promise<IdeaVerification> {
      const idea = requireIdea(ideaId);
      const at = now();
      // `#546`: `verifiedClaims` re-reads the ledger and then awaits the
      // verifier, so the rows it judged can be replaced before this write lands.
      // The write is guarded by the same compare-and-retry as the claim writers:
      // a ledger that moved while the verifier ran is verified again instead of
      // being overwritten with the pre-await rows, which used to drop a source
      // attached in that window. `changed` is read from the rows the successful
      // pass actually judged, so another writer's transition is not reported as
      // this run's.
      for (let attempt = 0; ; attempt += 1) {
        const { report, rows } = await verifiedClaims(idea, at);
        const claims = report.claims;
        let conflict = false;
        store.transaction(() => {
          if (!sameClaimSet(store.listClaims(idea.id, principal.ownerId), rows)) {
            conflict = true;
            return;
          }
          store.putClaims(idea.id, claims, principal.ownerId);
          const eventId = store.appendEvent(
            "claims.verified",
            idea.id,
            principal.ownerId,
            { claims: claims.length },
            at,
          );
          store.enqueueOutbox?.(
            eventId,
            "claims.verified",
            idea.id,
            { claims: claims.length },
            at,
          );
        });
        if (conflict) {
          if (attempt >= ATTACH_RETRIES) {
            throw new ApplicationValidationError(
              "CLAIM_BUSY",
              `the claims of ${idea.id} changed ${attempt + 1} times while they were verified; retry`,
            );
          }
          continue;
        }
        const before = new Map(rows.map((claim) => [claim.id, claim.status]));
        const counts: Record<Claim["status"], number> = {
          inferred: 0,
          verified: 0,
          unsupported: 0,
          contradicted: 0,
          unknown: 0,
        };
        const changed: IdeaVerification["changed"] = [];
        for (const claim of claims) {
          counts[claim.status] += 1;
          const from = before.get(claim.id);
          if (from !== undefined && from !== claim.status) {
            changed.push({ id: claim.id, from, to: claim.status });
          }
        }
        return {
          idea_id: idea.id,
          total: claims.length,
          counts,
          changed,
          verifications: report.verifications,
        };
      }
    },

    getIdeaView(ideaId: string): IdeaView {
      const idea = requireIdea(ideaId);
      const pack = packFor(idea);
      const constraint = constraintFor(idea, now());
      const claims = store.listClaims(idea.id, principal.ownerId);
      const gates = store.listGates(idea.id, principal.ownerId);
      return {
        idea,
        claims,
        gates,
        brief: store.getBriefByIdea(idea.id, principal.ownerId),
        constraint,
        blocking: blockingQuestions(constraint, pack.questions).map(
          (q) => q.variable,
        ),
        next_question: selectNextQuestion(constraint, pack.questions),
        readiness: ideaReadiness({
          idea,
          claims,
          gates,
          constraint,
          questions: pack.questions,
        }),
      };
    },

    getBriefView(ideaId: string): Brief | null {
      return store.getBriefByIdea(ideaId, principal.ownerId);
    },

    nextQuestion(ideaId: string): ConstraintView {
      const idea = requireIdea(ideaId);
      const pack = packFor(idea);
      const state = constraintFor(idea, now());
      const blocking = blockingQuestions(state, pack.questions).map(
        (q) => q.variable,
      );
      // An outcome without a realised result is not evidence: it has not
      // happened yet, so it must not shift a prior. Outcomes from another
      // vertical are excluded too: a grant deadline says nothing about an iGEM
      // timeline, even when the variable names rhyme.
      const outcomes = store.listOutcomes(principal.ownerId).filter(
        (outcome): outcome is Outcome & { realised_success: boolean } =>
          typeof outcome.realised_success === "boolean" &&
          (store.getIdea(outcome.idea_id, principal.ownerId)?.vertical ?? vertical.id) === pack.id,
      );
      const states = new Map<string, ConstraintState>();
      for (const outcome of outcomes) {
        if (states.has(outcome.idea_id)) continue;
        const answered = store.getConstraintState(outcome.idea_id, principal.ownerId);
        if (answered) states.set(outcome.idea_id, answered);
      }
      return {
        idea_id: idea.id,
        state,
        ready: blocking.length === 0,
        blocking,
        question: selectNextQuestion(state, pack.questions),
        questions: pack.questions,
        priors: questionPriors(
          pack.questions,
          observationsFromOutcomes(outcomes, states, pack.questions),
        ),
      };
    },

    listFragments(limit = 50, cursor?: PageCursor): Fragment[] {
      return store.listFragments(principal.ownerId, limit, cursor);
    },

    // The order is the store's (`created_at DESC, id DESC`), not a sort over the
    // whole table: a page that sorts in memory cannot be resumed by a cursor
    // (#170). `limit` goes to SQL for the same reason.
    listIdeas(options: ListIdeasOptions = {}): Idea[] {
      const { status, limit = 50, cursor } = options;
      // Ordered and sliced here as well as in SQL: an `ApplicationStore` that
      // predates cursors returns its rows in insertion order, and a port that
      // ignores a page parameter must neither reorder the list nor leak every row
      // to the caller (#170). The stored expression and this one agree on the
      // key, so a page is not re-sorted into a different order here.
      const key = (idea: Idea) => String(idea.updated_at ?? idea.created_at ?? "");
      return store
        .listIdeas(principal.ownerId, status, cursor, limit)
        .slice(0, limit)
        .sort((left, right) => key(right).localeCompare(key(left)) || right.id.localeCompare(left.id));
    },

    counts(): ApplicationCounts {
      return store.counts(principal.ownerId);
    },
  };
}
