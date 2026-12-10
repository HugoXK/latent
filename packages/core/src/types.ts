import type * as GeneratedSchemas from "./generated/schemas.js";

// Derived from the generated schema types: a schema enum change widens these
// unions too, so code that types a value with them cannot silently disagree.
export type Privacy = GeneratedSchemas.Fragment["privacy"];
export type FragmentKind = GeneratedSchemas.Fragment["kind"];

export type Fragment = GeneratedSchemas.Fragment;

export type ConfidenceBasis = GeneratedSchemas.Claim["confidence_basis"];
export type ClaimStatus = GeneratedSchemas.Claim["status"];
export type SourceKind = GeneratedSchemas.ClaimSource["kind"];

export type Source = GeneratedSchemas.ClaimSource;

export type Claim = GeneratedSchemas.Claim;

export type IdeaStatus =
  | "fragment"
  | "developed"
  | "incubating"
  | "verifying"
  | "viable"
  | "parked"
  | "killed"
  | "briefed"
  | "learned";

export type HypothesisVariant = "conservative" | "ambitious" | "cross_domain";
export type AssumptionStatus = "unconfirmed" | "confirmed" | "refuted";
export type RiskLevel = "low" | "medium" | "high";

export interface Hypothesis {
  id: string;
  variant: HypothesisVariant;
  statement: string;
  confidence: number;
  confidence_basis: ConfidenceBasis;
  assumption_ids?: string[];
  claim_ids?: string[];
}

export interface Assumption {
  id: string;
  statement: string;
  status: AssumptionStatus;
  risk: RiskLevel;
  evidence_ref?: string | null;
  decided_by?: string | null;
}

export interface OpenQuestion {
  id: string;
  question: string;
  expected_information_gain: number;
  variable?: string | null;
  answered?: boolean;
  dependsOn?: GeneratedSchemas.IdeaQuestionDependency[];
}

/**
 * Where a keyset page resumes: the sort key of the last row a caller saw, never
 * a row offset. A cursor is opaque to the caller; `#170` encodes it as base64url
 * of `created_at,id` at the HTTP edge.
 */
export interface PageCursor {
  created_at: string;
  id: string;
}

export interface Idea {
  id: string;
  version: number;
  fragment_ids?: string[];
  vertical?: string;
  title: string;
  one_liner: string;
  status: IdeaStatus;
  hypotheses: Hypothesis[];
  assumptions: Assumption[];
  claims: string[];
  open_questions?: OpenQuestion[];
  gate_ids?: string[];
  brief_ref?: string | null;
  /**
   * `#158`: the gate evidence and the actor that made `viable` reachable.
   * `promote()` is the only writer. The schema conditional that requires this
   * field exactly while the idea is viable or briefed is `#599` and is not
   * enforced at this tip: here the record is readable but still optional.
   */
  promotion?: Promotion;
  created_at?: string;
  updated_at?: string;
  schema_version?: "1.0.0";
}

export type GateStatus = "pass" | "fail" | "unknown" | "waived";
export type GateFallback =
  | "change_readout"
  | "change_host"
  | "reduce_scope"
  | "compute_only"
  | "none";
export type GateDecider = "rule" | "model" | "human";

/**
 * `#158`: the promotion record. Both halves are generated, so the schema enum
 * for `mode` and for the actor `kind` cannot drift from these names.
 */
export type Promotion = GeneratedSchemas.IdeaPromotion;
export type PromotionActor = GeneratedSchemas.IdeaActor;
export type PromotionMode = GeneratedSchemas.IdeaPromotion["mode"];

// The three unions above are hand-written, so the generated `Gate` interface
// cannot vouch for them by aliasing (ADR 0021 keeps `Gate` hand-written for its
// optional `evidence`). Without a check, renaming a value in
// `data/schemas/gate.schema.json` regenerated this file and left the union
// compiling against a schema that had moved (#136). These assertions make that
// a `tsc --noEmit` error at the named line instead of a silent drift.
type Equal<A, B> = (<T>() => T extends A ? 1 : 2) extends <T>() => T extends B
  ? 1
  : 2
  ? true
  : false;
type Expect<T extends true> = T;

type _GateStatusMatchesSchema = Expect<
  Equal<GateStatus, GeneratedSchemas.Gate["status"]>
>;
type _GateFallbackMatchesSchema = Expect<
  Equal<GateFallback, GeneratedSchemas.Gate["fallback"]>
>;
type _GateDeciderMatchesSchema = Expect<
  Equal<GateDecider, GeneratedSchemas.Gate["decided_by"]>
>;

// The model wire contract also uses these hand-written unions. They are
// aliased into `ports.ts` from the generated schema types, but the unions above
// stay hand-written for the stored primitives, so pin the two views together:
// a variant or a risk renamed in `reconstruct-output.schema.json` must fail
// `tsc --noEmit` here instead of drifting at the adapter boundary (#181).
type _WireVariantMatchesSchema = Expect<
  Equal<
    HypothesisVariant,
    GeneratedSchemas.ReconstructOutputHypothesis["variant"]
  >
>;
type _WireRiskMatchesSchema = Expect<
  Equal<RiskLevel, GeneratedSchemas.ReconstructOutputAssumption["risk"]>
>;

export interface Gate {
  id: string;
  idea_id?: string;
  name: string;
  status: GateStatus;
  criteria: string;
  falsifier: string;
  controls?: string[];
  evidence?: string[];
  fallback: GateFallback;
  hard?: boolean;
  decided_by: GateDecider;
  reason?: string | null;
  decided_at?: string | null;
  schema_version?: "1.0.0";
}

export type BriefValidatorName =
  | "citation"
  | "numeric"
  | "existence"
  | "vertical_rules";

export interface BriefValidator {
  name: BriefValidatorName;
  status: "pass" | "fail" | "skipped";
  detail?: string | null;
}

export interface BriefRisk {
  risk: string;
  trigger: string;
  fallback: GateFallback;
}

export interface BriefSection {
  text: string;
  claim_ids?: string[];
}

export interface BriefCollision {
  kind: "mechanism" | "interface" | "sequence";
  prior_id: string;
  prior_label: string;
  severity: "high" | "medium";
  note: string;
  /** Claims that depend on the colliding element; optional evidence link. */
  claim_ids?: string[];
  /** The prior-art source for this collision, when one is known. */
  source_url?: string | null;
}

export interface BriefCollisionCheck {
  status: "checked" | "not_checked";
  note: string;
}

export interface BriefExtraSection {
  title: string;
  text: string;
}

/** Set-level diversity of the hypotheses a brief was compiled from (#195). */
export interface BriefDiversity {
  score: number;
  floor: number;
  pass: boolean;
}

export interface Brief {
  id: string;
  idea_id: string;
  idea_version: number;
  format?: "markdown" | "json" | "html";
  one_liner: string;
  problem: BriefSection;
  approach: BriefSection;
  evidence: string[];
  risks: BriefRisk[];
  collisions?: BriefCollision[];
  collision_check?: BriefCollisionCheck;
  sections?: BriefExtraSection[];
  next_steps: string[];
  unknowns: string[];
  compiled_at?: string;
  validators: BriefValidator[];
  diversity?: BriefDiversity;
  schema_version?: "1.0.0";
}

/**
 * What happened to an idea once it left the workshop. Append-only: the store
 * refuses a second write of the same id, and a correction is a new outcome that
 * names the row it `supersedes`. `realised_success` is the field the priors
 * module reads (#160).
 */
export interface Outcome {
  id: string;
  idea_id: string;
  decision: "approved" | "tested" | "shipped" | "abandoned";
  decided_at: string;
  realised_success?: boolean;
  supersedes?: string;
  notes?: string;
  schema_version?: "1.0.0";
}

export type MemoryNodeType = "fragment" | "idea" | "claim" | "gate" | "outcome";

export type MemoryRelation = GeneratedSchemas.MemoryEdge["relation"];

export interface MemoryNodeRef {
  type: MemoryNodeType;
  id: string;
}

export type MemoryEdge = GeneratedSchemas.MemoryEdge;
