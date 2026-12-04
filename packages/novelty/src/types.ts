export type NoveltyNodeKind =
  | "project"
  | "part"
  | "mechanism"
  | "host"
  | "readout"
  | "substrate"
  | "evidence"
  | "idea";

export type NoveltyEdgeKind =
  | "uses"
  | "improves"
  | "collides_with"
  | "requires"
  /** A BLAST hit links a candidate part to the prior part it aligns to. */
  | "blast";

export interface NoveltyNode {
  id: string;
  kind: NoveltyNodeKind;
  label: string;
  properties?: Record<string, unknown>;
}

export interface NoveltyEdge {
  from: string;
  to: string;
  kind: NoveltyEdgeKind;
  note?: string;
}

export interface CandidateMechanism {
  id?: string;
  mechanism: string;
  interface: string;
  host: string;
  readout: string;
  substrate?: string;
  sequence_hash?: string;
  /** Raw sequence letters, used to hash the snapshot and to query BLAST. */
  sequence?: string;
}

export type CollisionKind = "mechanism" | "interface" | "sequence";
export type CollisionSeverity = "high" | "medium";

/** Where a collision came from; a hit without one is reported as unverified. */
export interface CollisionEvidence {
  prior_id: string;
  /** Hash of the prior's sequence (or of the prior record), when one is known. */
  snapshot_hash?: string;
  /** The source span or URL that carries the prior, when one is known. */
  span?: string;
}

export interface CollisionHit {
  kind: CollisionKind;
  prior_id: string;
  prior_label: string;
  severity: CollisionSeverity;
  note: string;
  /**
   * `true` when a prior carries the same mechanism as the candidate. This is
   * the fact; whether that fact blocks the candidate is `blocks`.
   *
   * A `sequence` hit is the one exception: it compares sequences, not
   * mechanisms, so it is always `matched: false` and says what it shares in
   * `matched_axes` (`["sequence"]`) and `note`. `blocks` alone carries the
   * verdict, so the two sequence paths (a project's `sequence_hash` and a
   * `part` node) cannot disagree (review finding 5).
   */
  matched: boolean;
  /** `true` when this hit alone makes the report `blocked`. */
  blocks: boolean;
  /** The tuple axes that were stated on both sides and agree. */
  matched_axes: string[];
  evidence: CollisionEvidence;
  /** Set when the hit carries no snapshot or span evidence. */
  unverified?: boolean;
}

export type CollisionVerdict = "novel" | "interface" | "blocked";

export interface CollisionReport {
  candidate: CandidateMechanism;
  hits: CollisionHit[];
  mechanism_collisions: number;
  interface_whitespace: number;
  sequence_collisions: number;
  verdict: CollisionVerdict;
  novelty_argument: string;
}
